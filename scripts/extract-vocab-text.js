const http=require('http'),fs=require('fs'),path=require('path'),puppeteer=require('puppeteer-core');
const ROOT='C:/Users/BRAVO 15/Downloads/web phien dich paper/public';
const DIR='C:/Users/BRAVO 15/Downloads/web phien dich paper/từ vựng';
const MIME={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html'};
const srv=http.createServer((q,r)=>{let p=decodeURIComponent(q.url.split('?')[0]);if(p.startsWith('/__pdf/')){return fs.readFile(path.join(DIR,p.slice(7)),(e,d)=>{if(e){r.writeHead(404);r.end()}else{r.writeHead(200,{'Content-Type':'application/pdf'});r.end(d)}})}const f=path.join(ROOT,p==='/'?'/index.html':p);fs.readFile(f,(e,d)=>{if(e){r.writeHead(404);r.end();}else{r.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});r.end(d);}});}).listen(8796,async()=>{
 const b=await puppeteer.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:'new',args:['--no-sandbox'],protocolTimeout:900000});
 const pg=await b.newPage();
 await pg.goto('http://localhost:8796/',{waitUntil:'domcontentloaded'});
 const files=fs.readdirSync(DIR).filter(f=>f.endsWith('.pdf'));
 const out={};
 for(const f of files){
  const r=await pg.evaluate(async(name)=>{
   const eng=await import('/js/pdf-layout-engine.js');const lib=await eng.ensurePdfJs();
   try{
    const pdf=await lib.getDocument({isEvalSupported:false,url:'/__pdf/'+encodeURIComponent(name)}).promise;
    const pages=[];const lim=Math.min(pdf.numPages,400);
    for(let p=1;p<=lim;p++){const pgx=await pdf.getPage(p);const tc=await pgx.getTextContent();
      // rebuild lines by y
      const rows=new Map();for(const it of tc.items){if(!it.str.trim())continue;const y=Math.round(it.transform[5]/3);const a=rows.get(y)||[];a.push([it.transform[4],it.str]);rows.set(y,a)}
      const lines=[...rows.entries()].sort((a,b)=>b[0]-a[0]).map(([y,a])=>a.sort((x,z)=>x[0]-z[0]).map(v=>v[1]).join(' ').replace(/\s+/g,' ').trim());
      pages.push(lines.join('\n'));}
    return {n:pdf.numPages,pages};
   }catch(e){return {err:String(e.message||e)}}
  },f);
  out[f]=r;
  console.log(f,r.err||('pages '+r.n+' chars '+r.pages.join('').length));
 }
 fs.writeFileSync('vocab_text.json',JSON.stringify(out));
 await b.close();srv.close();});
