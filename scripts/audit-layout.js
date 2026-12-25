#!/usr/bin/env node
// Needs puppeteer-core (not a project dependency): npm i --no-save puppeteer-core
// Layout audit: compares every text item of the original PDF (pdf.js) with the extracted blocks.
// Reports (1) text lying inside a text block that the block does not contain, (2) text outside every block.
const http=require('http'),fs=require('fs'),path=require('path'),puppeteer=require('puppeteer-core');
const ROOT=path.join(__dirname,'..','public');
const [,,FILE,OUT,PORT='8765']=process.argv;
if(!FILE||!OUT){console.error('usage: node scripts/audit-layout.js <file.pdf> <report.json> [port]   (needs puppeteer-core and Chrome; CHROME_PATH overrides the default location)');process.exit(2);}
const MIME={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html'};
const srv=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);const f=path.join(ROOT,p==='/'?'/index.html':p);fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);r.end();}else{r.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});r.end(d);}});}).listen(+PORT,async()=>{
 const b=await puppeteer.launch({executablePath:process.env.CHROME_PATH||'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox'],protocolTimeout:900000});
 const pg=await b.newPage();pg.on('pageerror',e=>console.log('PAGEERR',e.message));
 await pg.goto(`http://localhost:${PORT}/`,{waitUntil:'domcontentloaded'});
 await pg.evaluate(()=>{const i=document.createElement('input');i.type='file';i.id='tf';document.body.appendChild(i);});
 await (await pg.$('#tf')).uploadFile(FILE);
 const res=await pg.evaluate(async()=>{
  const eng=await import('/js/pdf-layout-engine.js');
  const file=document.getElementById('tf').files[0];
  const lib=await eng.ensurePdfJs();
  // how many times pdf.js has to read each page's drawing list: every read of a scanned page decodes its pictures again (seconds each)
  const parses={};
  const probe=await lib.getDocument({isEvalSupported:false,data:new Uint8Array(await file.arrayBuffer())}).promise;
  const proto=Object.getPrototypeOf(await probe.getPage(1));
  const pump=proto._pumpOperatorList;
  proto._pumpOperatorList=function(a){parses[this.pageNumber]=(parses[this.pageNumber]||0)+1;return pump.call(this,a);};
  await probe.destroy();
  const doc=await eng.extractPdfWithVisualLayout(file);
  proto._pumpOperatorList=pump;
  const pdf=await lib.getDocument({isEvalSupported:false,data:new Uint8Array(await file.arrayBuffer())}).promise;
  const norm=s=>String(s||'').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
  const blockText=b=>typeof b.source==='string'?b.source:JSON.stringify(b.source||'');
  const pages=[];
  for(let p=1;p<=pdf.numPages;p++){
    const page=await pdf.getPage(p);const vp=page.getViewport({scale:1});const tc=await page.getTextContent();
    const items=[];
    for(const it of tc.items){ if(!it.str||!it.str.trim())continue; const t=lib.Util.transform(vp.transform,it.transform);
      const h=Math.hypot(t[2],t[3])||10; items.push({s:it.str,x:t[4]/vp.width*100,y:(t[5]-h)/vp.height*100,w:(it.width||0)/vp.width*100,h:h/vp.height*100}); }
    const bl=doc.blocks.filter(b=>b.pdfLayout&&b.pdfLayout.page===p);
    const uncovered=items.filter(it=>{const cx=it.x+it.w/2,cy=it.y+it.h*0.6;return !bl.some(b=>{const l=b.pdfLayout;return cx>=l.xPct-0.6&&cx<=l.xPct+l.wPct+0.6&&cy>=l.yPct-0.6&&cy<=l.yPct+l.hPct+0.6;});});
    const pdfLetters=norm(items.map(i=>i.s).join(''));
    const blkLetters=norm(bl.map(blockText).join(''));
    // multiset recall
    const cnt=new Map();for(const ch of blkLetters)cnt.set(ch,(cnt.get(ch)||0)+1);
    let miss=0;for(const ch of pdfLetters){const c=cnt.get(ch)||0;if(c>0)cnt.set(ch,c-1);else miss++;}
    const lost=[];const byType={};
    for(const it of items){const cx=it.x+it.w/2,cy=it.y+it.h*0.6;const cov=bl.filter(b=>{const l=b.pdfLayout;return cx>=l.xPct-0.6&&cx<=l.xPct+l.wPct+0.6&&cy>=l.yPct-0.6&&cy<=l.yPct+l.hPct+0.6;});
      const n=norm(it.s);if(n.length<3)continue;
      if(!cov.length)continue;
      const textual=cov.filter(b=>!['figure','table','math'].includes(b.type));
      if(!textual.length){const ty=cov[0].type;byType[ty]=(byType[ty]||0)+n.length;continue;}
      if(!textual.some(b=>norm(blockText(b)).includes(n)))lost.push({s:it.s.slice(0,40),x:+it.x.toFixed(1),y:+it.y.toFixed(1),t:textual[0].type});}
    pages.push({p,lost,byType,items:items.length,pdfChars:pdfLetters.length,blkChars:blkLetters.length,missChars:miss,
      uncovered:uncovered.map(u=>({s:u.s.slice(0,60),x:+u.x.toFixed(1),y:+u.y.toFixed(1)}))});
  }
  return {blocks:doc.blocks.length,parses,scannedPages:doc.sourceMeta&&doc.sourceMeta.scannedPages,list:doc.blocks.map(b=>({p:b.pdfLayout&&b.pdfLayout.page,scan:b.isPageScan||undefined,type:b.type,col:b.pdfLayout?b.pdfLayout.colIndex:-1,source:blockText(b).slice(0,200)})),pages,figures:doc.blocks.filter(b=>b.type==="figure").map(b=>({page:b.pdfLayout.page,x:+b.pdfLayout.xPct.toFixed(1),y:+b.pdfLayout.yPct.toFixed(1),w:+b.pdfLayout.wPct.toFixed(1),h:+b.pdfLayout.hPct.toFixed(1)})),captions:doc.blocks.filter(b=>b.type==="caption").map(b=>({page:b.pdfLayout.page,text:String(b.source).slice(0,80)}))};
 });
 fs.writeFileSync(OUT,JSON.stringify(res));const lost=res.pages.flatMap(p=>p.lost.map(l=>'p'+p.p+' '+l.t+' '+JSON.stringify(l.s)+'@'+l.x+','+l.y));const furn=res.pages.reduce((n,p)=>n+p.uncovered.filter(u=>u.y>6.5&&u.y<92).length,0);console.log('blocks',res.blocks,'| text inside a block but missing from it:',lost.length,'| text outside every block (not header/footer):',furn);lost.slice(0,30).forEach(l=>console.log('  LOST',l));
 await b.close();srv.close();});
