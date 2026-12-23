/**
 * Client-Side Browser AI Engine:
 *   1. Offline / Zero-Quota Neural Translation powered by @huggingface/transformers (ONNX / WebGPU / WASM)
 *      — runs 100% locally in the user's browser (Opus-MT / Bergamot-style NMT models) with 0 API cost.
 *   2. Local Semantic Embedding Reranker (Xenova/all-MiniLM-L6-v2 quantized ONNX) for Chat-with-Paper RAG.
 *   3. Academic Paper Read-Aloud Controller (Web Speech API with Vietnamese/English voices & speed control).
 */

const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.0/dist/transformers.min.js';

const OPUS_MT_MODELS = {
  'en->vi': 'Xenova/opus-mt-en-vi',
  'vi->en': 'Xenova/opus-mt-vi-en',
  'en->fr': 'Xenova/opus-mt-en-fr',
  'fr->en': 'Xenova/opus-mt-fr-en',
  'en->de': 'Xenova/opus-mt-en-de',
  'de->en': 'Xenova/opus-mt-de-en',
  'en->zh': 'Xenova/opus-mt-en-zh',
  'zh->en': 'Xenova/opus-mt-zh-en',
  'en->es': 'Xenova/opus-mt-en-es',
  'es->en': 'Xenova/opus-mt-es-en',
  'en->ru': 'Xenova/opus-mt-en-ru',
  'ru->en': 'Xenova/opus-mt-ru-en',
  'en->ja': 'Xenova/opus-mt-en-jap'
};

let transformersLibPromise = null;
const translatorPipelines = new Map();
let embedderPromise = null;

async function loadTransformers() {
  if (!transformersLibPromise) {
    transformersLibPromise = import(/* @vite-ignore */ TRANSFORMERS_CDN).then((mod) => {
      if (mod?.env) {
        mod.env.allowLocalModels = false;
        mod.env.useBrowserCache = true;
      }
      return mod;
    }).catch((err) => {
      transformersLibPromise = null;
      throw err;
    });
  }
  return transformersLibPromise;
}

export function getOfflineTranslationModel(sourceLang, targetLang) {
  const sl = String(sourceLang || 'en').toLowerCase().split('-')[0];
  const tl = String(targetLang || 'vi').toLowerCase().split('-')[0];
  const resolvedSl = sl === 'auto' ? (tl === 'vi' ? 'en' : 'vi') : sl;
  return OPUS_MT_MODELS[`${resolvedSl}->${tl}`] || null;
}

/**
 * Translate document blocks 100% locally inside the browser using ONNX Neural MT (0 quota, 0 cloud calls).
 */
export async function translateBlocksLocallyInBrowser(blocks, { sourceLang = 'en', targetLang = 'vi', onProgress = null } = {}) {
  const modelId = getOfflineTranslationModel(sourceLang, targetLang);
  if (!modelId) {
    throw new Error(`Chưa có mô hình ONNX cục bộ cho cặp ngôn ngữ ${sourceLang.toUpperCase()} → ${targetLang.toUpperCase()} (hiện hỗ trợ Anh ↔ Việt/Trung/Pháp/Đức/Nhật/Tây Ban Nha/Nga).`);
  }

  if (onProgress) onProgress(0, blocks.length, `Đang tải mô hình AI cục bộ (${modelId.split('/').pop()}) về trình duyệt...`);
  const { pipeline } = await loadTransformers();

  if (!translatorPipelines.has(modelId)) {
    const p = pipeline('translation', modelId, {
      dtype: 'q8',
      progress_callback: (info) => {
        if (onProgress && info?.status === 'progress' && Number.isFinite(info.progress)) {
          onProgress(0, blocks.length, `Đang tải mô hình cục bộ (chỉ tải 1 lần): ${Math.round(info.progress)}%`);
        }
      }
    }).catch((err) => {
      translatorPipelines.delete(modelId);
      throw err;
    });
    translatorPipelines.set(modelId, p);
  }

  const translator = await translatorPipelines.get(modelId);
  const skipTypes = new Set(['figure', 'math', 'table', 'masthead', 'authors', 'pagenote']);
  const out = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (skipTypes.has(b.type) || typeof b.source !== 'string' || !b.source.trim()) {
      out.push({ ...b, translated: b.source });
      continue;
    }
    if (onProgress) {
      onProgress(i + 1, blocks.length, `AI cục bộ (0 tốn quota): đang dịch đoạn ${i + 1}/${blocks.length}...`);
    }
    // Split long paragraphs by sentence so Opus-MT stays under its 512-token limit cleanly
    const sentences = b.source.match(/[^.!?]+[.!?]+(?:\s+|$)|[^.!?]+$/g) || [b.source];
    const parts = [];
    for (const sent of sentences) {
      const clean = sent.trim();
      if (!clean) continue;
      try {
        const res = await translator(clean, { max_new_tokens: 256 });
        const text = Array.isArray(res) ? res[0]?.translation_text : res?.translation_text;
        parts.push((text || clean).trim());
      } catch {
        parts.push(clean);
      }
    }
    out.push({ ...b, translated: parts.join(' ').trim() || b.source, edited: false });
  }
  return out;
}

function cosineSim(a, b) {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na * nb) || 1);
}

/**
 * Create a client-side Semantic Embedding reranker (Xenova/all-MiniLM-L6-v2 ONNX) for Chat-with-Paper RAG.
 */
export async function getBrowserSemanticReranker(onStatus = null) {
  if (!embedderPromise) {
    embedderPromise = (async () => {
      if (onStatus) onStatus('Đang khởi động Semantic Embedding AI (Transformers.js ONNX)...');
      const { pipeline } = await loadTransformers();
      const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { dtype: 'q8' });
      if (onStatus) onStatus('Semantic AI (ONNX) đã sẵn sàng');
      return extractor;
    })().catch((err) => {
      embedderPromise = null;
      throw err;
    });
  }
  const extractor = await embedderPromise;

  return async (query, candidates) => {
    const qOut = await extractor(query, { pooling: 'mean', normalize: true });
    const qVec = qOut.data;
    const scored = [];
    for (const c of candidates) {
      const cOut = await extractor(c.trg.slice(0, 512), { pooling: 'mean', normalize: true });
      const sem = cosineSim(qVec, cOut.data);
      scored.push({ ...c, score: c.score * 0.45 + sem * 8.0, semanticScore: sem });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored;
  };
}

/**
 * Academic Paper Read-Aloud Controller (Web Speech API) — speaks translated paper blocks cleanly.
 */
export class PaperSpeechReader {
  constructor({ onBlockHighlight = null, onStateChange = null } = {}) {
    this.onBlockHighlight = onBlockHighlight;
    this.onStateChange = onStateChange;
    this.queue = [];
    this.idx = 0;
    this.speaking = false;
    this.rate = 1.05;
    this.lang = 'vi-VN';
  }

  isSupported() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  start(doc, targetLang = 'vi', rate = 1.05) {
    if (!this.isSupported()) return false;
    this.stop();
    this.rate = rate;
    const langMap = { vi: 'vi-VN', en: 'en-US', zh: 'zh-CN', ja: 'ja-JP', fr: 'fr-FR', de: 'de-DE', ko: 'ko-KR' };
    this.lang = langMap[String(targetLang || 'vi').split('-')[0]] || 'vi-VN';

    this.queue = (doc?.blocks || [])
      .filter((b) => !['figure', 'math', 'table', 'masthead', 'copyright'].includes(b.type))
      .map((b) => ({
        id: b.id,
        text: String(b.translated || b.source || '')
          .replace(/\$[^$]+\$/g, ' công thức ')
          .replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1')
          .replace(/\*\*([^*\n]+)\*\*/g, '$1')
          .replace(/(?<![*\w])\*([^*\n]+)\*(?![*\w])/g, '$1')
          .replace(/\s+/g, ' ')
          .trim()
      }))
      .filter((x) => x.text.length >= 4);

    if (!this.queue.length) return false;
    this.idx = 0;
    this.speaking = true;
    this.onStateChange?.(true, 0, this.queue.length);
    this._speakCurrent();
    return true;
  }

  _speakCurrent() {
    if (!this.speaking || this.idx >= this.queue.length) {
      this.stop();
      return;
    }
    const item = this.queue[this.idx];
    this.onBlockHighlight?.(item.id);
    this.onStateChange?.(true, this.idx + 1, this.queue.length);

    const utt = new SpeechSynthesisUtterance(item.text);
    utt.lang = this.lang;
    utt.rate = this.rate;
    const voices = window.speechSynthesis.getVoices() || [];
    const voice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(this.lang.slice(0, 2).toLowerCase()));
    if (voice) utt.voice = voice;

    utt.onend = () => {
      if (!this.speaking) return;
      this.idx += 1;
      this._speakCurrent();
    };
    utt.onerror = () => {
      if (!this.speaking) return;
      this.idx += 1;
      this._speakCurrent();
    };
    window.speechSynthesis.speak(utt);
  }

  stop() {
    this.speaking = false;
    try {
      if (this.isSupported()) window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    this.onBlockHighlight?.(null);
    this.onStateChange?.(false, 0, 0);
  }
}
