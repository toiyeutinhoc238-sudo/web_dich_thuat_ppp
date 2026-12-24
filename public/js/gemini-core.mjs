/**
 * Which Gemini models to call, in what order, and what to do when one is out of quota.
 * Shared by the browser (gemini-client.js) and the Node server (lib/translator.js).
 *
 * Why a list and not one model: gemini-2.5-flash was shut down on 2026-12-01 (the API now answers those calls with the
 * lite model), and the free tier counts requests per model per day, so walking the list also adds the daily allowances
 * together. A model that is out of quota is skipped until its window reopens.
 */

export const TRANSLATION_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
/** Small jobs (name list, term lookup): the lite models have the larger free allowance, the strong ones are kept for translation. */
export const LIGHT_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.6-flash'];

const REPLACED = {
  'gemini-1.5-flash': 'gemini-3.6-flash',
  'gemini-1.5-pro': 'gemini-3.8-flash',
  'gemini-2.0-flash': 'gemini-3.6-flash',
  'gemini-2.0-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-2.5-flash': 'gemini-3.6-flash',
  'gemini-2.5-pro': 'gemini-3.8-flash'
};

/** The models to try, the preferred one (a saved setting or GEMINI_MODEL) first. */
export function modelChain(preferred = '', { light = false } = {}) {
  const base = light ? LIGHT_MODELS : TRANSLATION_MODELS;
  const p = String(preferred || '').trim();
  return p ? [...new Set([REPLACED[p] || p, ...base])] : [...base];
}

/** Translation needs (next to) no reasoning. Gemini 3 takes thinkingLevel; the strong models have no "minimal"; 2.5 takes a budget. */
export function thinkingConfigFor(model) {
  const m = String(model || '');
  if (m.startsWith('gemini-2.5')) return { thinkingBudget: 0 };
  if (/^gemini-(?:3\.[78]|3\.1-pro|4)/.test(m)) return { thinkingLevel: 'low' };
  if (m.startsWith('gemini-3')) return { thinkingLevel: 'minimal' };
  return null;
}

export function endpointsFor(apiKey, model) {
  const m = encodeURIComponent(model);
  const k = encodeURIComponent(apiKey);
  const studio = `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`;
  const vertex = `https://aiplatform.googleapis.com/v1/publishers/google/models/${m}:generateContent?key=${k}`;
  return String(apiKey).startsWith('AQ.') ? [vertex, studio] : [studio, vertex];
}

/** Milliseconds until the free daily counters reset (midnight Pacific time). */
export function msUntilPacificMidnight(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(now);
    const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
    return Math.max(60000, 86400000 - ((get('hour') % 24) * 3600 + get('minute') * 60 + get('second')) * 1000);
  } catch {
    return 6 * 3600 * 1000;
  }
}

/** What went wrong and, when the server says so, how long to stay away. */
export function geminiFailure(status, payload) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload || {});
  const delay = /retryDelay"?\s*:\s*"([\d.]+)s/i.exec(text) || /retry in ([\d.]+)\s*s/i.exec(text);
  const retryMs = delay ? Math.ceil(Number(delay[1]) * 1000) : 0;
  let kind = 'other';
  if (status === 429) kind = /PerDay|per day|daily/i.test(text) || /limit: 0\b/.test(text) ? 'daily' : 'minute';
  else if (status === 400) kind = /API[_ ]?key/i.test(text) ? 'auth' : 'badrequest';
  else if (status === 401) kind = 'auth';
  else if (status === 403) kind = 'endpoint';
  else if (status === 404) kind = 'nomodel';
  else if (status === 408 || status >= 500) kind = 'overloaded';
  return { kind, retryMs };
}

/** How long a model (or endpoint) stays out of use after a failure; null when the failure says nothing about the model. */
export function blockDuration({ kind, retryMs }) {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  if (kind === 'daily') return { ms: clamp(retryMs || msUntilPacificMidnight(), 60000, 24 * 3600 * 1000), daily: true };
  if (kind === 'minute') return { ms: clamp(retryMs || 30000, 2000, 90000) };
  if (kind === 'overloaded') return { ms: 30000 };
  if (kind === 'nomodel' || kind === 'endpoint') return { ms: 10 * 60000 };
  return null;
}

export function createModelState(now = () => Date.now()) {
  const until = new Map();
  return {
    block(key, ms, daily = false) { until.set(key, { t: now() + ms, daily }); },
    blockedMs(key) { const v = until.get(key); return v ? Math.max(0, v.t - now()) : 0; },
    isDaily(key) { const v = until.get(key); return Boolean(v && v.daily && v.t > now()); },
    clear() { until.clear(); }
  };
}

/** Complete {"id":…,"translated":…} objects from a reply that was cut off or wrapped in stray text. */
export function salvageJsonItems(raw) {
  const s = String(raw || '');
  const out = [];
  const open = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') open.push(i);
    else if (c === '}' && open.length) {
      const start = open.pop();
      try {
        const o = JSON.parse(s.slice(start, i + 1));
        if (o && o.id !== undefined && typeof o.translated === 'string') out.push(o);
      } catch { /* not an item */ }
    }
  }
  return out;
}

/** JSON from a model reply that may carry a code fence or stray words around it. */
export function parseModelJson(raw) {
  const cleaned = String(raw || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    // only the shape the reply starts with: a cut-off array must not come back as one of its inner objects
    const i = cleaned.search(/[[{]/);
    if (i >= 0) {
      const j = cleaned.lastIndexOf(cleaned[i] === '[' ? ']' : '}');
      if (j > i) {
        try { return JSON.parse(cleaned.slice(i, j + 1)); } catch { /* not complete */ }
      }
    }
    throw err;
  }
}

function failure(kind, message, extra = {}) {
  const err = new Error(message);
  err.kind = kind;
  Object.assign(err, extra);
  return err;
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

/** One model, on whichever endpoint the key can use. */
async function callModel(model, { apiKey, prompt, images, json, salvage, maxOutputTokens, timeoutMs, dead, gate, fetchImpl }) {
  const base = { temperature: 0.1, maxOutputTokens, ...(json ? { responseMimeType: 'application/json' } : {}) };
  const thinking = thinkingConfigFor(model);
  const configs = thinking ? [{ ...base, thinkingConfig: thinking }, base] : [base];
  let last = null;

  for (const url of endpointsFor(apiKey, model)) {
    const host = new URL(url).host;
    if (dead.blockedMs(host) || dead.blockedMs(`${host}|${model}`)) continue;
    for (const generationConfig of configs) {
      if (gate) await gate();
      let res;
      let data = {};
      try {
        res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [...images.map((im) => ({ inline_data: { mime_type: im.mime, data: im.data } })), { text: prompt }] }],
            generationConfig
          }),
          signal: AbortSignal.timeout(timeoutMs)
        });
        data = await res.json().catch((e) => {
          if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw e;
          return {};
        });
      } catch (e) {
        if (e?.name === 'TimeoutError' || e?.name === 'AbortError') throw failure('overloaded', 'Gemini trả lời quá lâu');
        last = failure('network', e?.message || 'Không kết nối được tới Gemini');
        break;
      }

      if (res.ok) {
        const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
        if (!text) throw failure('empty', `Mô hình không trả về nội dung (${data?.candidates?.[0]?.finishReason || 'trống'})`);
        if (!json) return text.trim();
        try {
          return parseModelJson(text);
        } catch {
          const items = salvage ? salvageJsonItems(text) : [];
          if (items.length) return items;
          throw failure('parse', 'Phản hồi của Gemini không phải JSON hợp lệ');
        }
      }

      const f = geminiFailure(res.status, data?.error || data);
      const message = data?.error?.message || `HTTP ${res.status}`;
      if (f.kind === 'badrequest' && generationConfig.thinkingConfig) continue; // a model that does not take the setting
      if (f.kind === 'endpoint' || f.kind === 'nomodel') {
        dead.block(f.kind === 'endpoint' ? host : `${host}|${model}`, 10 * 60000);
        last = failure(f.kind, message, { status: res.status });
        break;
      }
      throw failure(f.kind, message, { status: res.status, retryMs: f.retryMs });
    }
  }
  throw last || failure('nomodel', `Không endpoint nào phục vụ model ${model}`);
}

/**
 * Ask the first model of `models` that can answer. A model out of quota or overloaded is skipped (and remembered);
 * when every model is only waiting for its per-minute window, wait for it. Returns { value, model }.
 * Throws with err.kind 'daily' when the day's allowance of every model is used up.
 */
export async function generateContent({
  apiKey, models, prompt, images = [], json = true, salvage = false, maxOutputTokens = 8192, timeoutMs = 120000,
  state, dead, gate = null, fetchImpl = (...a) => fetch(...a), sleep = sleepMs
}) {
  const call = { apiKey, prompt, images, json, salvage, maxOutputTokens, timeoutMs, dead, gate, fetchImpl };
  let last = null;
  for (let round = 0; round < 3; round++) {
    for (const model of models) {
      const key = `${apiKey}|${model}`;
      if (state.blockedMs(key)) continue;
      try {
        return { value: await callModel(model, call), model };
      } catch (err) {
        if (err.kind === 'auth' || err.kind === 'other' || err.kind === 'network' || err.kind === 'parse') throw err;
        const block = blockDuration(err);
        if (block) state.block(key, block.ms, block.daily);
        last = err;
      }
    }
    const waits = models.map((m) => (state.isDaily(`${apiKey}|${m}`) ? Infinity : state.blockedMs(`${apiKey}|${m}`)));
    const soonest = Math.min(...waits);
    if (soonest === 0 || soonest > 65000) break; // nothing is merely waiting for its per-minute window
    await sleep(soonest + 250);
  }
  if (models.every((m) => state.isDaily(`${apiKey}|${m}`))) {
    throw failure('daily', 'Đã hết hạn mức Gemini miễn phí trong ngày của mọi model.', { status: 429 });
  }
  throw last || failure('minute', 'Gemini tạm thời chưa dùng được, thử lại sau ít phút.', { status: 429 });
}
