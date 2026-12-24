'use strict';
/**
 * Mock defense on the server. The browser sends the paper's text and the student's answers as fields, never a prompt:
 * the prompts are built here (from public/js/defense-core.mjs) and answered with the shared AI key.
 */
const path = require('path');
const { pathToFileURL } = require('url');
const { callServerGeminiJson } = require('./translator');

let corePromise = null;
const loadCore = () => (corePromise ||= import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'defense-core.mjs')).href));

// a crafted request can send anything: only text and numbers are read out of it
const clip = (v, max) => (typeof v === 'string' || typeof v === 'number' ? String(v).slice(0, max) : '');
const clipList = (v, count, max) => (Array.isArray(v) ? v : []).slice(0, count).map((x) => clip(x, max)).filter(Boolean);
const num = (v) => (typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN);
const fields = (body) => (body && typeof body === 'object' ? body : {});

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400, code: 'BAD_REQUEST' });
}

/** The committee's written comments and its questions, easiest first. { unavailable: true } when no model answers. */
async function questions(request) {
  const core = await loadCore();
  const body = fields(request);
  const options = core.sessionOptions(body);
  const title = clip(body.title, 300);
  const context = clip(body.context, core.CONTEXT_CHARS + 4000);
  if (context.trim().length < 300) throw badRequest('Bài quá ngắn để hội đồng đặt câu hỏi.');
  // the strong models first, then the light ones; the backup providers take far smaller requests: a shorter excerpt last
  let raw = null;
  let list = [];
  for (const [text, light] of [[context, false], [context, true], [core.shortenContext(context, 9000), true]]) {
    raw = await callServerGeminiJson(core.buildQuestionsPrompt({ ...options, title, context: text }), { light, maxOutputTokens: 12000, timeoutMs: 75000 });
    list = core.normalizeQuestions(raw);
    if (list.length) break;
  }
  return list.length ? { review: core.normalizeReview(raw?.review), questions: list } : { unavailable: true };
}

// a mark or the closing words: the light models, then the strong ones when those are stuck (a student is waiting)
async function askShort(prompt, normalize) {
  for (const light of [true, false]) {
    const value = normalize(await callServerGeminiJson(prompt, { light, maxOutputTokens: 4096, timeoutMs: 35000 }));
    if (value) return value;
  }
  return null;
}

/** One answer marked against the paper, with the examiner's follow-up question. */
async function grade(request) {
  const core = await loadCore();
  const body = fields(request);
  const question = clip(body.question, 900).trim();
  const answer = clip(body.answer, 6000).trim();
  if (!question || !answer) throw badRequest('Thiếu câu hỏi hoặc câu trả lời.');
  const prompt = core.buildGradePrompt({
    ...core.sessionOptions(body),
    question,
    answer,
    level: num(body.level),
    keyPoints: clipList(body.keyPoints, 5, 300),
    passages: (Array.isArray(body.passages) ? body.passages : []).slice(0, 8).map((p) => ({ page: num(p?.page) || 1, text: clip(p?.text, 1200) })),
    earlier: body.earlier ? { question: clip(body.earlier.question, 900), answer: clip(body.earlier.answer, 3000) } : null
  });
  const marked = await askShort(prompt, core.normalizeGrade);
  return marked ? { grade: marked } : { unavailable: true };
}

/** The chair's closing words over the whole session; the scores are computed by the app. */
async function verdict(request) {
  const core = await loadCore();
  const body = fields(request);
  const rounds = (Array.isArray(body.rounds) ? body.rounds : []).slice(0, 16).map((r) => ({
    level: num(r?.level) || 2,
    question: clip(r?.question, 400),
    score: typeof r?.score === 'number' ? r.score : null,
    gaps: clipList(r?.gaps, 4, 200)
  }));
  if (!rounds.length) throw badRequest('Chưa có câu nào để kết luận.');
  const prompt = core.buildVerdictPrompt({ ...core.sessionOptions(body), title: clip(body.title, 300), rounds });
  const closing = await askShort(prompt, core.normalizeVerdict);
  return closing ? { verdict: closing } : { unavailable: true };
}

module.exports = { steps: new Map([['questions', questions], ['grade', grade], ['verdict', verdict]]) };
