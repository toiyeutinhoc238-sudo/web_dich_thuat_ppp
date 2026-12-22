/**
 * Windowed Lazy PDF Page Image Manager (RAM Guard for 50-150 Page Theses & Books)
 * Keeps high-DPI page bitmaps mounted only for the currently visible pages ± buffer window,
 * swapping distant offscreen pages to a 1x1 transparent placeholder while preserving exact layout dimensions.
 */

const BLANK_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

let activeObserver = null;

export function attachWindowedPdfImageManager(paneEl, { minPagesToActivate = 10, rootMarginPx = 2200 } = {}) {
  if (activeObserver) {
    activeObserver.disconnect();
    activeObserver = null;
  }
  if (!paneEl || typeof IntersectionObserver === 'undefined') return;

  const imgs = Array.from(paneEl.querySelectorAll('.pdf-page-sheet > img.pdf-page-img'));
  if (imgs.length < minPagesToActivate) return;

  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    if (!img.dataset.realSrc && img.getAttribute('src') && img.getAttribute('src') !== BLANK_PIXEL) {
      img.dataset.realSrc = img.getAttribute('src');
    }
    // Keep first 4 pages hydrated immediately; dehydrate far pages until scrolled near
    if (i >= 4 && img.dataset.realSrc) {
      img.setAttribute('src', BLANK_PIXEL);
    }
  }

  activeObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const img = entry.target;
        const realSrc = img.dataset.realSrc;
        if (!realSrc) continue;
        if (entry.isIntersecting) {
          if (img.getAttribute('src') !== realSrc) {
            img.setAttribute('src', realSrc);
          }
        } else if (img.getAttribute('src') !== BLANK_PIXEL) {
          img.setAttribute('src', BLANK_PIXEL);
        }
      }
    },
    { root: paneEl, rootMargin: `${rootMarginPx}px 0px` }
  );

  for (const img of imgs) activeObserver.observe(img);
}
