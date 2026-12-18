const crypto = require('crypto');

function makeId(prefix = 'blk') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Parses real academic plain text or Markdown into structured blocks
 * preserving headings, display LaTeX equations ($$...$$), tables, footnotes, and continuous paragraphs.
 */
function parseAcademicText(rawText) {
  const normalized = (rawText || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const blocks = [];
  const lines = normalized.split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();

    if (!line) {
      i++;
      continue;
    }

    // Display Math block $$ ... $$
    if (line.startsWith('$$')) {
      const mathLines = [line];
      if (!line.endsWith('$$') || line === '$$') {
        i++;
        while (i < lines.length) {
          mathLines.push(lines[i]);
          if (lines[i].trim().endsWith('$$')) break;
          i++;
        }
      }
      const formula = mathLines.join('\n').trim();
      blocks.push({
        id: makeId('math'),
        type: 'math',
        source: formula,
        translated: formula,
        edited: false
      });
      i++;
      continue;
    }

    // Markdown Table detection
    if (line.startsWith('|') && i + 1 < lines.length && lines[i + 1].trim().match(/^\|[\s:-]+\|/)) {
      const parseRow = (r) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());

      const headers = parseRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push({
        id: makeId('tbl'),
        type: 'table',
        source: { headers, rows },
        translated: { headers: [...headers], rows: rows.map((r) => [...r]) },
        edited: false
      });
      continue;
    }

    // Heading (#, ##, ###)
    const mdHeading = line.match(/^(#{1,3})\s+(.+)$/);
    if (mdHeading) {
      const level = mdHeading[1].length;
      blocks.push({
        id: makeId('hd'),
        type: level === 1 && blocks.length === 0 ? 'title' : 'heading',
        level,
        source: mdHeading[2].trim(),
        translated: '',
        edited: false
      });
      i++;
      continue;
    }

    if (
      /^(Abstract|Introduction|Background|Related Work|Methodology|Methods|Experiments|Results|Discussion|Conclusion|References|Tóm tắt|Giới thiệu|Phương pháp|Kết quả|Kết luận)$/i.test(line) ||
      /^\d+(\.\d+)*\.?\s+[A-ZÀ-Ỹ][^\n]{2,70}$/.test(line)
    ) {
      blocks.push({
        id: makeId('hd'),
        type: 'heading',
        level: 2,
        source: line,
        translated: '',
        edited: false
      });
      i++;
      continue;
    }

    // Footnote or reference line
    if (/^\[\d+\]\s+/.test(line)) {
      const footLines = [line];
      i++;
      while (i < lines.length && /^\[\d+\]\s+/.test(lines[i].trim())) {
        footLines.push(lines[i].trim());
        i++;
      }
      blocks.push({
        id: makeId('fn'),
        type: 'footnote',
        source: footLines.join(' '),
        translated: '',
        edited: false
      });
      continue;
    }

    // Continuous paragraph (join consecutive wrapped lines smoothly into flowing sentences)
    const paraLines = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('$$') &&
      !lines[i].trim().startsWith('|') &&
      !/^\[\d+\]\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }

    const paraText = paraLines
      .reduce((acc, cur) => {
        if (!acc) return cur;
        if (acc.endsWith('-') && /^[a-z]/.test(cur)) return acc.slice(0, -1) + cur;
        return `${acc} ${cur}`;
      }, '')
      .replace(/\s+/g, ' ')
      .trim();

    const isFirstShortLine = blocks.length === 0 && paraText.length < 140 && !paraText.endsWith('.');
    blocks.push({
      id: makeId('p'),
      type: isFirstShortLine ? 'title' : 'paragraph',
      source: paraText,
      translated: '',
      edited: false
    });
  }

  return blocks;
}

/**
 * Extracts real text from uploaded TXT, MD, TEX, DOCX, or PDF without generating mock content.
 */
function parseUploadedFile({ fileName, contentBase64, plainText, pages, layout }) {
  const ext = (fileName || '').split('.').pop().toLowerCase();

  if (plainText && plainText.trim()) {
    const blocks = parseAcademicText(plainText);
    return {
      title: (fileName || 'Tài liệu học thuật').replace(/\.[^.]+$/, ''),
      sourceType: ext === 'pdf' ? (layout === '2-column' ? 'pdf-2col' : 'pdf') : ext || 'txt',
      sourceMeta: {
        fileName: fileName || 'document',
        pages: pages || Math.max(1, Math.ceil(plainText.length / 2600)),
        layout: layout || (ext === 'pdf' ? '2-column' : 'single-column'),
        citationId: `File ${ext.toUpperCase()}`
      },
      blocks
    };
  }

  let extracted = '';
  if (contentBase64) {
    const buf = Buffer.from(contentBase64, 'base64');
    if (ext === 'txt' || ext === 'md' || ext === 'tex') {
      extracted = buf.toString('utf8');
    } else if (ext === 'pdf') {
      const rawLatin = buf.toString('latin1');
      const matches = [];
      const regex = /\(([^()\\]{4,240})\)\s*Tj/g;
      let m;
      while ((m = regex.exec(rawLatin)) !== null && matches.length < 300) {
        const clean = m[1].replace(/[^\x20-\x7E]/g, ' ').trim();
        if (clean.length > 3) matches.push(clean);
      }
      extracted = matches.join(' ');
    } else if (ext === 'docx') {
      const rawUtf8 = buf.toString('utf8');
      const xmlMatches = rawUtf8.match(/<w:t[^>]*>([^<]+)<\/w:t>/g);
      if (xmlMatches) {
        extracted = xmlMatches.map((tag) => tag.replace(/<[^>]+>/g, '')).join(' ');
      }
    }
  }

  if (!extracted || !extracted.trim()) {
    throw new Error(
      `Không đọc được lớp văn bản từ file "${fileName || 'tài liệu'}". Nếu đây là file PDF dạng ảnh scan, vui lòng dùng PDF có text layer, mã nguồn .tex, DOCX hoặc dán văn bản trực tiếp.`
    );
  }

  return {
    title: (fileName || 'Tài liệu học thuật').replace(/\.[^.]+$/, ''),
    sourceType: ext === 'pdf' ? 'pdf' : ext || 'txt',
    sourceMeta: {
      fileName: fileName || 'document',
      pages: Math.max(1, Math.ceil(extracted.length / 2200)),
      layout: 'single-column',
      citationId: `File ${ext.toUpperCase()}`
    },
    blocks: parseAcademicText(extracted)
  };
}

/**
 * Fetches REAL metadata & abstract from arXiv API or Crossref DOI API.
 * Never returns fabricated/mock paper content.
 */
async function parsePaperUrl(inputUrl) {
  const trimmed = (inputUrl || '').trim();
  const arxivMatch = trimmed.match(/(?:arxiv\.org\/(?:abs|pdf)\/)?(\d{4}\.\d{4,5}(?:v\d+)?)/i);
  const doiMatch = trimmed.match(/(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)/i);

  if (arxivMatch) {
    const arxivId = arxivMatch[1];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`, {
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`arXiv API trả về mã lỗi ${res.status}`);
      const xml = await res.text();
      const entryMatch = xml.match(/<entry>([\s\S]*?)<\/entry>/);
      if (!entryMatch) throw new Error(`Không tìm thấy bài báo arXiv:${arxivId}`);
      const entry = entryMatch[1];
      const title = (entry.match(/<title>([\s\S]*?)<\/title>/) || [])[1]?.replace(/\s+/g, ' ').trim();
      const summary = (entry.match(/<summary>([\s\S]*?)<\/summary>/) || [])[1]?.replace(/\s+/g, ' ').trim();
      const authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((a) => a[1].trim()).join(', ');
      if (!title || !summary) throw new Error(`Không đọc được tiêu đề/tóm tắt từ arXiv:${arxivId}`);

      return {
        title: `${title} (arXiv:${arxivId})`,
        sourceType: 'arxiv',
        sourceMeta: {
          fileName: `arXiv:${arxivId}`,
          pages: 1,
          layout: 'single-column',
          citationId: `arXiv:${arxivId}`
        },
        blocks: [
          { id: makeId('t'), type: 'title', source: title, translated: '', edited: false },
          { id: makeId('m'), type: 'meta', source: `${authors} — arXiv:${arxivId}`, translated: `${authors} — arXiv:${arxivId}`, edited: false },
          { id: makeId('h'), type: 'heading', level: 2, source: 'Abstract', translated: '', edited: false },
          { id: makeId('p'), type: 'paragraph', source: summary, translated: '', edited: false }
        ]
      };
    } catch (err) {
      throw new Error(`Không thể tải dữ liệu thật từ arXiv:${arxivId} (${err.message}). Bạn có thể tải file PDF/TeX từ arXiv rồi kéo thả trực tiếp vào đây.`);
    } finally {
      clearTimeout(timeout);
    }
  }

  if (doiMatch) {
    const doiId = doiMatch[1];
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doiId)}`, {
        signal: controller.signal
      });
      if (!res.ok) throw new Error(`Crossref API trả về mã lỗi ${res.status}`);
      const data = await res.json();
      const msg = data?.message;
      const title = Array.isArray(msg?.title) ? msg.title[0] : '';
      const authors = (msg?.author || [])
        .map((a) => [a.given, a.family].filter(Boolean).join(' '))
        .filter(Boolean)
        .join(', ');
      const abstractRaw = (msg?.abstract || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

      if (!title) throw new Error(`Không tìm thấy thông tin bài báo cho DOI ${doiId}`);

      const blocks = [
        { id: makeId('t'), type: 'title', source: title, translated: '', edited: false }
      ];
      if (authors) {
        blocks.push({ id: makeId('m'), type: 'meta', source: `${authors} — DOI: ${doiId}`, translated: `${authors} — DOI: ${doiId}`, edited: false });
      }
      if (abstractRaw) {
        blocks.push(
          { id: makeId('h'), type: 'heading', level: 2, source: 'Abstract', translated: '', edited: false },
          { id: makeId('p'), type: 'paragraph', source: abstractRaw, translated: '', edited: false }
        );
      } else {
        throw new Error(`Bài báo DOI ${doiId} ("${title}") không công khai toàn văn qua Crossref API. Vui lòng tải file PDF của bài báo và kéo thả trực tiếp vào đây.`);
      }

      return {
        title: `${title} (DOI: ${doiId})`,
        sourceType: 'doi',
        sourceMeta: {
          fileName: `DOI: ${doiId}`,
          pages: 1,
          layout: 'single-column',
          citationId: doiId
        },
        blocks
      };
    } catch (err) {
      throw new Error(err.message);
    } finally {
      clearTimeout(timeout);
    }
  }

  throw new Error('Liên kết không hợp lệ. Vui lòng nhập đúng URL/ID arXiv (VD: 2401.04088) hoặc mã DOI (VD: 10.1038/...).');
}

module.exports = {
  parseAcademicText,
  parseUploadedFile,
  parsePaperUrl
};
