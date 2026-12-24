// What the app switches off on a small machine, and where it warns that Google sign-in is refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLowMemoryDevice, inAppBrowserName } from '../public/js/device-profile.mjs';

const CHROME_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const SAFARI_IPADOS = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 13; SM-A135F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';

test('4 GB and less counts as a small machine; iPhones and iPads do too (they report nothing and cap each tab)', () => {
  assert.equal(isLowMemoryDevice({ deviceMemory: 4, userAgent: CHROME_PC }), true);
  assert.equal(isLowMemoryDevice({ deviceMemory: 2, userAgent: CHROME_ANDROID }), true);
  assert.equal(isLowMemoryDevice({ deviceMemory: 8, userAgent: CHROME_PC }), false);
  assert.equal(isLowMemoryDevice({ userAgent: SAFARI_IPHONE }), true);
  assert.equal(isLowMemoryDevice({ userAgent: SAFARI_IPADOS, maxTouchPoints: 5 }), true); // iPadOS says "Macintosh"
  assert.equal(isLowMemoryDevice({ userAgent: SAFARI_IPADOS, maxTouchPoints: 0 }), false); // a real Mac
  assert.equal(isLowMemoryDevice({ userAgent: CHROME_PC }), false); // Firefox and others that say nothing
});

test('the browsers built into chat apps are recognised, ordinary ones are not', () => {
  const cases = [
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Zalo iOS/432 ZaloTheme/light ZaloLanguage/vn', 'Zalo'],
    [CHROME_ANDROID.replace('Mobile Safari', 'Version/4.0 Mobile Safari') + ' Zalo android/230201', 'Zalo'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/440.0]', 'Facebook'],
    ['Mozilla/5.0 (Linux; Android 13; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0 Mobile Safari/537.36 [FB_IAB/MESSENGER;FBAV/440.0]', 'Facebook'],
    [`${SAFARI_IPHONE} Instagram 320.0`, 'Instagram'],
    [`${SAFARI_IPHONE} musical_ly_33.0`, 'TikTok'],
    [`${SAFARI_IPHONE} Line/13.20.0`, 'LINE'],
    ['Mozilla/5.0 (Linux; Android 12; Pixel; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0 Mobile Safari/537.36', 'ứng dụng khác']
  ];
  for (const [ua, name] of cases) assert.equal(inAppBrowserName(ua), name, ua);
  for (const ua of [CHROME_PC, SAFARI_IPHONE, SAFARI_IPADOS, CHROME_ANDROID, 'Mozilla/5.0 Baseline/1.0']) assert.equal(inAppBrowserName(ua), '', ua);
});
