// Pages the text layer cannot give us (scans, fonts that map to nonsense) are read by OCR while the document is translated.
// The reader marks each of them with a picture of the whole page (a figure block with isPageScan); here its words take that place.

/** A page read by OCR costs one call of the day's OCR allowance, so one document takes only so many. */
export const SCAN_PAGES_MAX = 40;

// out of OCR for today, no run to charge it to, or no OCR at all: asking for the next page would only fail again
const STOP_CODES = new Set(['OCR_DAILY_LIMIT', 'DAILY_LIMIT', 'RUN_REQUIRED', 'NO_SERVER_KEY']);

/**
 * @param blocks the document's blocks; those with isPageScan are read
 * @param imageOf (block) -> data URL of the page picture
 * @param ocrPage (dataUrl) -> [{ type, text }]; throws on failure
 * @param toBlocks (items, pageNumber, scanBlock) -> blocks for that page
 * @returns {{blocks: Array, read: number, unread: number}}
 */
export async function readScanPages(blocks, { imageOf, ocrPage, toBlocks, maxPages = SCAN_PAGES_MAX, concurrency = 2, onProgress } = {}) {
  const scans = (blocks || []).filter((b) => b.isPageScan);
  if (!scans.length) return { blocks, read: 0, unread: 0 };
  const todo = scans.slice(0, maxPages);
  const found = new Map(); // page number -> the blocks read from it
  let next = 0;
  let done = 0;
  let stopped = false;
  const worker = async () => {
    while (next < todo.length && !stopped) {
      const scan = todo[next++];
      const page = scan.pdfLayout.page;
      const url = imageOf(scan);
      if (url) {
        try {
          const made = toBlocks(await ocrPage(url), page, scan);
          if (made.length) found.set(page, made);
        } catch (err) {
          if (err?.status === 401) throw err;
          if (STOP_CODES.has(err?.code) || err?.status === 404 || err?.status === 503) stopped = true;
        }
      }
      onProgress?.(++done, todo.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, worker));
  return { blocks: putPages(blocks, found), read: found.size, unread: scans.length - found.size };
}

/** The words of a read page replace everything the text layer had there (a stamp, nonsense), in the page's place. */
function putPages(blocks, pages) {
  if (!pages.size) return blocks;
  const out = [];
  const placed = new Set();
  for (const b of blocks) {
    const page = b.pdfLayout?.page;
    if (!pages.has(page)) out.push(b);
    else if (!placed.has(page)) {
      placed.add(page);
      out.push(...pages.get(page));
    }
  }
  return out;
}

/**
 * A step that works on a rearranged copy of the document (paragraphs cut by a page break joined into one) hands back a
 * list to be put in the original order. Pages read by OCR during that step are new blocks: they stand where their page was.
 */
export function inOriginalOrder(original, result) {
  const byId = new Map(result.map((b) => [b.id, b]));
  const known = new Set(original.map((b) => b.id));
  const read = new Map(); // page number -> blocks the original did not have
  for (const b of result) {
    if (known.has(b.id) || !b.ocrRecovered) continue;
    const page = b.pdfLayout?.page;
    if (!read.has(page)) read.set(page, []);
    read.get(page).push(b);
  }
  return putPages(original.map((o) => byId.get(o.id) || o), read);
}
