/**
 * What the device can be asked to hold. A phone or laptop with 4 GB of memory or less loses the tab when a long PDF
 * comes with a 80 MB model and a PDF built ahead of time, so those extras are left out there.
 */
/** The chat app whose built-in browser this is ("" in a normal browser). Google refuses to sign people in there ("disallowed_useragent"). */
export function inAppBrowserName(userAgent = globalThis.navigator?.userAgent) {
  const ua = String(userAgent || '');
  const apps = [['Zalo', /Zalo/i], ['Facebook', /FBAN|FBAV|FB_IAB|MessengerForiOS/], ['Instagram', /Instagram/], ['TikTok', /TikTok|musical_ly|BytedanceWebview/i],
    ['LINE', /\bLine\//], ['WeChat', /MicroMessenger/], ['ứng dụng khác', /;\s*wv\)/]];
  const hit = apps.find(([, re]) => re.test(ua));
  return hit ? hit[0] : '';
}

/**
 * How many extra pdf.js workers may draw the pages of a long scanned PDF ahead (page-pool.mjs): only on a computer that reports 8 GB
 * or more (a worker decoding a large scan takes a few hundred MB) and 8 threads or more. Safari and Firefox report no memory size.
 */
export function pageWorkerCount(nav = globalThis.navigator) {
  if (!nav || isLowMemoryDevice(nav) || /Android|Mobi|iPhone|iPad|iPod/i.test(String(nav.userAgent || ''))) return 0;
  if (!(nav.deviceMemory >= 8) || !(nav.hardwareConcurrency >= 8)) return 0;
  return Math.min(3, Math.floor(nav.hardwareConcurrency / 4));
}

export function isLowMemoryDevice(nav = globalThis.navigator) {
  if (!nav) return false;
  if (nav.deviceMemory && nav.deviceMemory <= 4) return true; // Chrome, Edge, Android; rounded to 0.25 .. 8
  // iPhone and iPad report no figure and Safari closes a heavy tab early (iPadOS says it is a Mac, with a touch screen)
  const ua = String(nav.userAgent || '');
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1);
}
