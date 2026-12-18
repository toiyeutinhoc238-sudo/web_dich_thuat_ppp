function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tableToMarkdown(tbl) {
  if (!tbl || !Array.isArray(tbl.headers)) return '';
  const head = `| ${tbl.headers.join(' | ')} |`;
  const sep = `| ${tbl.headers.map(() => '---').join(' | ')} |`;
  const rows = (tbl.rows || []).map((r) => `| ${r.join(' | ')} |`).join('\n');
  return `${head}\n${sep}\n${rows}`;
}

function tableToHtml(tbl) {
  if (!tbl || !Array.isArray(tbl.headers)) return '';
  const ths = tbl.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join('');
  const trs = (tbl.rows || [])
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join('')}</tr>`)
    .join('');
  return `<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`;
}

function exportMarkdown(doc) {
  const lines = [];
  for (const b of doc.blocks || []) {
    const val = b.translated || b.source;
    if (b.type === 'title') {
      lines.push(`# ${val}`, '');
    } else if (b.type === 'heading') {
      lines.push(`${'#'.repeat(b.level || 2)} ${val}`, '');
    } else if (b.type === 'math') {
      lines.push(val, '');
    } else if (b.type === 'table') {
      lines.push(tableToMarkdown(val), '');
    } else if (b.type === 'footnote') {
      lines.push(`> ${val}`, '');
    } else {
      lines.push(String(val || ''), '');
    }
  }
  return lines.join('\n').trim() + '\n';
}

function exportBilingualMarkdown(doc) {
  const lines = [
    `# ${doc.title} — Bản đối chiếu song ngữ`,
    '',
    `> Ngôn ngữ: ${doc.sourceLang?.toUpperCase() || 'AUTO'} → ${doc.targetLang?.toUpperCase() || 'VI'} | Chuyên ngành: ${doc.domain || 'general'} | Văn phong: ${doc.tone || 'formal'}`,
    '',
    '| Văn bản gốc (Source) | Bản dịch học thuật (Translation) |',
    '| --- | --- |'
  ];

  for (const b of doc.blocks || []) {
    if (b.type === 'table') {
      lines.push('', `### Bảng (Source)`, tableToMarkdown(b.source), '', `### Bảng (Translation)`, tableToMarkdown(b.translated || b.source), '');
      continue;
    }
    const src = String(b.source || '').replace(/\n/g, ' ').replace(/\|/g, '\\|');
    const tr = String(b.translated || b.source || '').replace(/\n/g, ' ').replace(/\|/g, '\\|');
    lines.push(`| ${src} | ${tr} |`);
  }

  return lines.join('\n').trim() + '\n';
}

function renderDocHtmlBody(doc, bilingual = false) {
  if (bilingual) {
    const rows = (doc.blocks || [])
      .map((b) => {
        if (b.type === 'table') {
          return `<tr><td>${tableToHtml(b.source)}</td><td>${tableToHtml(b.translated || b.source)}</td></tr>`;
        }
        const cls = b.type === 'math' ? 'math-cell' : b.type === 'heading' || b.type === 'title' ? 'heading-cell' : '';
        return `<tr><td class="${cls}">${escapeHtml(b.source)}</td><td class="${cls}">${escapeHtml(b.translated || b.source)}</td></tr>`;
      })
      .join('\n');
    return `
      <h1>${escapeHtml(doc.title)}</h1>
      <p class="meta">Bản xuất song ngữ — ScholarLingo Academic Translation Studio</p>
      <table class="bilingual-table">
        <thead><tr><th>Văn bản gốc (Source)</th><th>Bản dịch học thuật (Translated)</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  return (doc.blocks || [])
    .map((b) => {
      const val = b.translated || b.source;
      if (b.type === 'title') return `<h1>${escapeHtml(val)}</h1>`;
      if (b.type === 'meta') return `<p class="meta">${escapeHtml(val)}</p>`;
      if (b.type === 'heading') return `<h2>${escapeHtml(val)}</h2>`;
      if (b.type === 'math') return `<div class="math-block">${escapeHtml(val)}</div>`;
      if (b.type === 'table') return tableToHtml(val);
      if (b.type === 'footnote') return `<div class="footnote">${escapeHtml(val)}</div>`;
      return `<p>${escapeHtml(val)}</p>`;
    })
    .join('\n');
}

function exportWordDoc(doc, bilingual = false) {
  const body = renderDocHtmlBody(doc, bilingual);
  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:w="urn:schemas-microsoft-com:office:word"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta charset="utf-8">
<title>${escapeHtml(doc.title)}</title>
<style>
  body { font-family: "Times New Roman", Georgia, serif; font-size: 12pt; line-height: 1.6; color: #161B26; margin: 2.2cm; }
  h1 { font-size: 18pt; color: #1E3A8A; margin-bottom: 8pt; }
  h2 { font-size: 13.5pt; color: #1E3A8A; margin-top: 16pt; margin-bottom: 6pt; border-bottom: 1px solid #E5E7EB; padding-bottom: 3pt; }
  p { text-align: justify; margin: 0 0 10pt 0; }
  .meta { color: #525C70; font-style: italic; font-size: 10.5pt; margin-bottom: 14pt; }
  .math-block { font-family: "Cambria Math", "Courier New", monospace; background: #F8FAFC; border-left: 3px solid #2F4F9E; padding: 10pt 12pt; margin: 10pt 0; }
  .footnote { font-size: 9.5pt; color: #4B5563; border-top: 1px solid #D1D5DB; padding-top: 8pt; margin-top: 16pt; }
  table { border-collapse: collapse; width: 100%; margin: 12pt 0; font-size: 10.5pt; }
  th, td { border: 1px solid #CBD5E1; padding: 6pt 8pt; vertical-align: top; }
  th { background: #EEF2FF; color: #1E3A8A; text-align: left; }
  .bilingual-table td { width: 50%; }
  .heading-cell { font-weight: bold; color: #1E3A8A; }
  .math-cell { font-family: "Courier New", monospace; background: #F8FAFC; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

module.exports = {
  exportMarkdown,
  exportBilingualMarkdown,
  exportWordDoc
};
