/**
 * Windowed Lazy PDF Page Image Manager (RAM Guard for 50-150 Page Theses & Books)
 * Locks exact aspect-ratio on each page sheet BEFORE swapping offscreen page bitmaps to a placeholder,
 * preventing any scroll jump or IntersectionObserver feedback loop while slashing mobile RAM usage.
 */

const BLANK_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

let activeObserver = null;

export function attachWindowedPdfImageManager(paneEl, { minPagesToActivate = 14, rootMarginPx = 2400 } = {}) {
  if (activeObserver) {
    activeObserver.disconnect();
    activeObserver = null;
  }
  if (!paneEl || typeof IntersectionObserver === 'undefined') return;

  const imgs = Array.from(paneEl.querySelectorAll('.pdf-page-sheet > img.pdf-page-bg'));
  if (imgs.length < minPagesToActivate) return;

  for (let i = 0; i < imgs.length; i++) {
    const img = imgs[i];
    const sheet = img.parentElement;
    // Lock exact aspect-ratio on the sheet so dehydrating an offscreen image NEVER collapses height!
    if (sheet && !sheet.style.aspectRatio && img.naturalWidth > 0 && img.naturalHeight > 0) {
      sheet.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`;
    }
    if (!img.dataset.realSrc && img.getAttribute('src') && img.getAttribute('src') !== BLANK_PIXEL) {
      img.dataset.realSrc = img.getAttribute('src');
    }
  }

  activeObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const img = entry.target;
        const realSrc = img.dataset.realSrc;
        const sheet = img.parentElement;
        if (!realSrc) continue;
        if (entry.isIntersecting) {
          if (img.getAttribute('src') !== realSrc) {
            img.setAttribute('src', realSrc);
          }
        } else if (sheet?.style.aspectRatio && img.getAttribute('src') !== BLANK_PIXEL) {
          // Only dehydrate once the sheet's exact aspect-ratio is locked (guarantees zero layout shift)
          img.setAttribute('src', BLANK_PIXEL);
        }
      }
    },
    { root: paneEl, rootMargin: `${rootMarginPx}px 0px` }
  );

  for (const img of imgs) activeObserver.observe(img);
}
