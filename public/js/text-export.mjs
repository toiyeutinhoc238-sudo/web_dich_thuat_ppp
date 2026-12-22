// Markdown exports shared by the browser (static mode) and the Node server, so both produce the same file.

const cell = (v) => String(v ?? '').replace(/\r?\n+/g, ' ').replace(/\|/g, '\\|').trim();

/** A GitHub-flavoured Markdown table from { headers, rows }; cells never break the row (pipes escaped, newlines flattened). */
export function tableToMarkdown(tbl) {
  if (!tbl || !Array.isArray(tbl.headers) || !tbl.headers.length) return '';
  const n = tbl.headers.length;
  const head = `| ${tbl.headers.map(cell).join(' | ')} |`;
  const sep = `| ${tbl.headers.map(() => '---').join(' | ')} |`;
  const rows = (tbl.rows || []).map((r) => {
    const cells = Array.from({ length: n }, (_, i) => cell((r || [])[i]));
    return `| ${cells.join(' | ')} |`;
  });
  return [head, sep, ...rows].join('\n');
}

/** A file-name stem that keeps any script (Chinese, Thai, Arabic ...) instead of turning it into underscores. */
export function safeFileStem(title, fallback = 'academic-translation') {
  const s = String(title || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/[^\p{L}\p{N}_ .-]+/gu, ' ')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 60);
  return s || fallback;
}

const blockQuote = (text) => String(text || '').split('\n').map((l) => `> ${l}`).join('\n');
const heading = (level, text) => `${'#'.repeat(Math.min(6, Math.max(1, Number(level) || 2)))} ${String(text || '').replace(/\n+/g, ' ')}`;

export function exportMarkdown(doc) {
  const lines = [];
  for (const b of doc.blocks || []) {
    if (b.type === 'figure') continue;
    const val = b.translated || b.source;
    if (b.type === 'title') lines.push(`# ${String(val || '').replace(/\n+/g, ' ')}`, '');
    else if (b.type === 'heading' || b.type === 'section-tag') lines.push(heading(b.level || 2, val), '');
    else if (b.type === 'bullet') lines.push(`- ${String(val || '').replace(/\n+/g, ' ')}`, '');
    else if (b.type === 'reference') lines.push(`${b.refNumber ? `${b.refNumber} ` : ''}${val}`, '');
    else if (b.type === 'math') lines.push(val, '');
    else if (b.type === 'table') {
      const t = tableToMarkdown(val && Array.isArray(val.headers) ? val : b.source);
      if (t) lines.push(t, '');
    } else if (b.type === 'footnote' || b.type === 'copyright') lines.push(blockQuote(val), '');
    else lines.push(String(val || ''), '');
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function exportBilingualMarkdown(doc) {
  const tableHead = ['| Văn bản gốc (Source) | Bản dịch học thuật (Translation) |', '| --- | --- |'];
  const lines = [
    `# ${doc.title} — Bản đối chiếu song ngữ`,
    '',
    `> Ngôn ngữ: ${doc.sourceLang?.toUpperCase() || 'AUTO'} → ${doc.targetLang?.toUpperCase() || 'VI'} | Chuyên ngành: ${doc.domain || 'general'} | Văn phong: ${doc.tone || 'formal'}`,
    '',
    ...tableHead
  ];
  let open = true; // is a bilingual row table currently open? (tables of the paper interrupt it)
  for (const b of doc.blocks || []) {
    if (b.type === 'figure') continue;
    if (b.type === 'table') {
      const src = tableToMarkdown(b.source);
      const tr = tableToMarkdown(b.translated && Array.isArray(b.translated.headers) ? b.translated : b.source);
      lines.push('', '**Bảng (Source)**', '', src, '', '**Bảng (Translation)**', '', tr, '');
      open = false;
      continue;
    }
    if (!open) { lines.push(...tableHead); open = true; } // a Markdown table needs its header again after the interruption
    const prefix = b.type === 'reference' && b.refNumber ? `${b.refNumber} ` : b.type === 'bullet' ? '• ' : '';
    lines.push(`| ${cell(`${prefix}${b.source || ''}`)} | ${cell(`${prefix}${b.translated || b.source || ''}`)} |`);
  }
  return lines.join('\n').trim() + '\n';
}
