/**
 * The mock defense window: settings, the committee's comments, one question at a time with its mark and follow-up, then
 * the verdict. A session is kept in this browser, per document, so it survives closing the window or reloading.
 */
import { buildDefenseContext, sessionOptions, fallbackQuestions, sessionScore, sessionReport, roundScore, LEVELS } from './defense-core.mjs';

const STORE = 'ppp_defense_';

const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key));
  } catch {
    return null;
  }
};
const writeJson = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or blocked: the session lives until the page is closed
  }
};

export function createDefensePanel({ modal, body, newButton, api, escapeHtml, showToast, searchIndex, retrievePassages, jumpToPage }) {
  let doc = null;
  let session = null;
  const sessions = new Map(); // docId -> session, so a request that is still running writes into what is on screen
  let pending = null; // { docId, label } while the committee is busy
  let failure = '';
  let saveTimer = 0;

  const esc = (s) => escapeHtml(String(s ?? ''));
  // "[Trang 3]" in the model's words becomes a button that shows the page
  const rich = (s) => esc(s).replace(/\[(?:Trang|Page)\s+(\d+)\]/gi, (m, p) => `<button type="button" class="chat-page-jump" data-page="${p}">${m}</button>`);
  const busy = () => pending && pending.docId === doc?.id;
  const save = (s = session) => s && writeJson(STORE + s.docId, s);
  const round = () => session.rounds[session.at];

  const card = (title, items) => (items?.length ? `<div class="defense-card"><h4>${esc(title)}</h4><ul>${items.map((x) => `<li>${rich(x)}</li>`).join('')}</ul></div>` : '');
  const tone = (n) => (n >= 7 ? 'good' : n >= 5 ? 'mid' : 'low');
  const button = (act, label, primary = false) => `<button type="button" class="${primary ? 'btn-primary' : 'btn-outline'} btn-sm" data-act="${act}">${esc(label)}</button>`;
  const answerBox = (field, value, placeholder) =>
    `<textarea class="defense-answer-input" data-draft="${field}" rows="5" placeholder="${esc(placeholder)}" aria-label="Câu trả lời của bạn">${esc(value || '')}</textarea>`;

  function marked(grade) {
    return `<div class="defense-mark"><span class="defense-score ${tone(grade.score)}">${grade.score}/10</span></div>
      ${card('Làm tốt', grade.good)}${card('Còn thiếu', grade.missing)}${card('Chưa đúng', grade.wrong)}
      ${grade.modelAnswer ? `<details class="defense-card"><summary>Câu trả lời gợi ý</summary><p>${rich(grade.modelAnswer)}</p></details>` : ''}`;
  }

  // -------------------------------------------------------------------------
  // Screens
  // -------------------------------------------------------------------------
  function setupScreen() {
    const last = sessionOptions(readJson(`${STORE}options`) || {});
    const select = (name, value, choices) =>
      `<select name="${name}">${choices.map(([v, label]) => `<option value="${v}"${String(value) === v ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
    return `<form class="defense-setup" data-form="setup">
      <p class="defense-intro">Hội đồng AI đọc <strong>${esc(doc?.title || 'bài đang mở')}</strong>, viết nhận xét phản biện, rồi hỏi bạn từ dễ đến khó: nắm nội dung, hiểu phương pháp, rồi chuyên môn. Mỗi câu trả lời được chấm theo nội dung bài, có câu trả lời gợi ý và câu hỏi xoáy.</p>
      <label class="defense-field">Buổi bảo vệ ${select('degree', last.degree, [['undergrad', 'Khóa luận đại học'], ['master', 'Luận văn thạc sĩ'], ['phd', 'Luận án tiến sĩ'], ['seminar', 'Báo cáo bài báo (journal club)']])}</label>
      <label class="defense-field">Bạn là ${select('role', last.role, [['author', 'Người thực hiện đề tài này'], ['presenter', 'Người trình bày bài của tác giả khác']])}</label>
      <label class="defense-field">Số câu hỏi ${select('count', last.count, [['6', '6 câu (khoảng 10 phút)'], ['9', '9 câu (khoảng 15 phút)'], ['12', '12 câu (khoảng 20 phút)']])}</label>
      <label class="defense-field">Vấn đáp bằng ${select('lang', last.lang, [['vi', 'Tiếng Việt'], ['en', 'English']])}</label>
      <div class="defense-actions"><button type="submit" class="btn-primary">Bắt đầu phiên phản biện</button></div>
    </form>`;
  }

  function reviewScreen() {
    const r = session.review || {};
    return `<h4 class="defense-heading">Nhận xét của phản biện về đề tài</h4>
      ${card('Điểm mạnh', r.strengths)}${card('Hạn chế', r.weaknesses)}${card('Đề nghị chỉnh sửa, bổ sung', r.suggestions)}
      <div class="defense-actions">${button('begin', `Vào phần vấn đáp (${session.questions.length} câu) →`, true)}</div>`;
  }

  function followUp(q, r) {
    if (!r.grade?.followUp) return '';
    let inner;
    if (r.followSkipped) inner = '<p class="defense-note">Đã bỏ qua câu hỏi thêm.</p>';
    else if (r.followAnswer === undefined) {
      inner = `${answerBox('followDraft', r.followDraft, 'Trả lời câu hỏi thêm…')}
        <div class="defense-actions">${button('follow', 'Trả lời', true)}${button('follow-skip', 'Bỏ qua')}</div>`;
    } else {
      inner = `<div class="defense-quote">${esc(r.followAnswer)}</div>
        ${r.followGrade ? marked(r.followGrade) : busy() ? '' : `<div class="defense-actions">${button('regrade-follow', 'Chấm lại', true)}</div>`}`;
    }
    return `<div class="defense-follow"><h4>${esc(q.examiner)} hỏi thêm</h4><p class="defense-question">${rich(r.grade.followUp)}</p>${inner}</div>`;
  }

  function questionScreen() {
    const i = session.at;
    const q = session.questions[i];
    const r = round();
    const last = i === session.questions.length - 1;
    const meta = `<div class="defense-meta">
      <span class="defense-chip">Câu ${i + 1}/${session.questions.length}</span>
      <span class="defense-chip level-${q.level}">Mức ${q.level} · ${esc(LEVELS[q.level])}</span>
      <span class="defense-chip">${esc(q.examiner)}</span></div>
      <p class="defense-question">${rich(q.question)}</p>`;
    const next = `<div class="defense-actions">${button('next', last ? 'Xem kết luận của hội đồng →' : 'Câu tiếp theo →', true)}</div>`;
    const stop = last ? '' : '<button type="button" class="defense-link" data-act="finish">Kết thúc phiên tại đây</button>';

    if (r.skipped) return `${meta}${card('Một câu trả lời tốt cần có', q.keyPoints)}${next}${stop}`;
    if (r.answer === undefined) {
      const pages = q.pages.map((p) => `<button type="button" class="chat-page-jump" data-page="${p}">[Trang ${p}]</button>`).join(' ');
      return `${meta}${answerBox('draft', r.draft, 'Trả lời như đang đứng trước hội đồng… (Ctrl+Enter để gửi)')}
        <div class="defense-actions">${button('answer', 'Gửi câu trả lời', true)}${button('hint', 'Gợi ý')}${button('skip', 'Bỏ qua câu này')}</div>
        ${r.hint ? `<p class="defense-note">${pages ? `Xem lại ${pages}.` : 'Xem lại phần liên quan trong bài.'} Câu trả lời cần có ${q.keyPoints.length || 'vài'} ý.</p>` : ''}
        ${stop}`;
    }
    const quote = `<div class="defense-quote">${esc(r.answer)}</div>`;
    if (session.offline) return `${meta}${quote}${card('Ý cần có (tự đối chiếu)', q.keyPoints)}${next}${stop}`;
    if (!r.grade) return `${meta}${quote}${busy() ? '' : `<div class="defense-actions">${button('regrade', 'Chấm lại', true)}${button('next', 'Để sau, sang câu khác')}</div>${stop}`}`;
    return `${meta}${quote}${marked(r.grade)}${followUp(q, r)}${next}${stop}`;
  }

  function verdictScreen() {
    const score = sessionScore(session.questions, session.rounds);
    const v = session.verdict;
    const byLevel = [1, 2, 3]
      .filter((l) => score.byLevel[l] !== null)
      .map((l) => `<span class="defense-chip level-${l}">${esc(LEVELS[l])}: ${score.byLevel[l]}/10</span>`)
      .join('');
    const rows = session.questions
      .map((q, i) => {
        const r = session.rounds[i];
        const s = roundScore(r);
        const mark = r.skipped ? 'bỏ qua' : s === null ? 'chưa chấm' : `${s}/10`;
        return `<li><strong>${i + 1}. (${esc(mark)})</strong> ${rich(q.question)}
          ${r.answer ? `<div class="defense-quote">${esc(r.answer)}</div>` : ''}
          ${r.grade?.modelAnswer ? `<p>Gợi ý: ${rich(r.grade.modelAnswer)}</p>` : q.keyPoints.length ? `<p>Ý cần có: ${esc(q.keyPoints.join('; '))}</p>` : ''}</li>`;
      })
      .join('');
    return `<h4 class="defense-heading">Kết luận phiên phản biện</h4>
      ${score.average === null ? '<p class="defense-note">Phiên này không có điểm.</p>' : `<div class="defense-mark"><span class="defense-score ${tone(score.average)}">${score.average}/10</span><span class="defense-note">${score.marked}/${score.total} câu được tính</span></div><div class="defense-meta">${byLevel}</div>`}
      ${v ? `<div class="defense-card"><h4>Nhận xét của Chủ tịch hội đồng</h4><p>${rich(v.overall)}</p></div>${card('Trả lời tốt', v.strengths)}${card('Cần ôn lại', v.revise)}${card('Chuẩn bị thêm trước buổi thật', v.advice)}` : ''}
      ${!v && !session.offline && score.marked && !busy() ? `<div class="defense-actions">${button('verdict', 'Lấy nhận xét của hội đồng', true)}</div>` : ''}
      <details class="defense-card"><summary>Xem lại từng câu</summary><ul class="defense-rows">${rows}</ul></details>
      ${session.review ? `<details class="defense-card"><summary>Nhận xét phản biện về đề tài</summary>${card('Điểm mạnh', session.review.strengths)}${card('Hạn chế', session.review.weaknesses)}${card('Đề nghị', session.review.suggestions)}</details>` : ''}
      <div class="defense-actions">${button('copy', 'Sao chép biên bản', true)}${button('download', 'Tải biên bản (.md)')}${button('new', 'Phiên mới')}</div>`;
  }

  function render() {
    const screen = !session ? setupScreen() : session.stage === 'review' ? reviewScreen() : session.stage === 'verdict' ? verdictScreen() : questionScreen();
    body.innerHTML = `${screen}
      ${busy() ? `<p class="defense-busy" role="status">${esc(pending.label)}</p>` : ''}
      ${failure ? `<p class="defense-error" role="alert">${esc(failure)}</p>` : ''}
      ${session ? '<p class="defense-note">Điểm và nhận xét do AI đưa ra để luyện tập, có thể sai; không thay cho đánh giá của hội đồng thật.</p>' : ''}`;
    if (busy()) body.querySelectorAll('button[data-act], button[type="submit"], textarea, select').forEach((el) => (el.disabled = true));
    newButton.classList.toggle('hidden', !session);
  }

  // one request at a time; an error is shown under the screen and the typed answer stays
  async function run(label, task) {
    if (pending) return showToast('Hội đồng đang bận, đợi một chút.');
    const docId = doc.id;
    pending = { docId, label };
    failure = '';
    render();
    try {
      await task();
    } catch (err) {
      if (doc?.id === docId) failure = err?.message || 'Không liên lạc được với máy chủ. Thử lại sau.';
    } finally {
      pending = null;
      render();
    }
  }

  // -------------------------------------------------------------------------
  // Steps
  // -------------------------------------------------------------------------
  async function start(choices) {
    const options = sessionOptions(choices);
    writeJson(`${STORE}options`, options);
    const target = doc;
    const context = buildDefenseContext(target);
    if (context.text.length < 300) return showToast('Bài này quá ngắn để hội đồng đặt câu hỏi.');
    await run('Hội đồng đang đọc bài và chuẩn bị câu hỏi (khoảng nửa phút)…', async () => {
      const res = await api.defense('questions', { ...options, title: context.title, context: context.text });
      const offline = !res?.questions?.length;
      const questions = offline ? fallbackQuestions(options) : res.questions;
      const started = { docId: target.id, title: target.title || '', options, review: offline ? null : res.review, questions, rounds: questions.map(() => ({})), at: 0, stage: offline ? 'ask' : 'review', offline };
      save(started);
      sessions.set(target.id, started);
      if (doc?.id === target.id) session = started;
      if (offline) showToast('AI tạm thời không dùng được: hội đồng hỏi bộ câu hỏi chung, bạn tự đối chiếu ý.', 6000);
    });
  }

  // the paragraphs an answer is marked against: the best matches for the question, then the pages it points to
  async function passagesFor(q, question) {
    const index = searchIndex();
    if (!index) return [];
    const found = await retrievePassages(index, `${question} ${q.keyPoints.join(' ')}`, { topK: 6 });
    for (const e of index.entries) {
      if (found.length >= 8) break;
      if (q.pages.includes(e.page) && e.type !== 'reference' && e.trg.length > 80 && !found.some((p) => p.blockId === e.blockId)) found.push({ blockId: e.blockId, page: e.page, text: e.trg });
    }
    return found.map((p) => ({ page: p.page, text: p.text }));
  }

  async function mark(follow) {
    const s = session;
    const q = s.questions[s.at];
    const r = s.rounds[s.at];
    await run('Giám khảo đang chấm…', async () => {
      const question = follow ? r.grade.followUp : q.question;
      const res = await api.defense('grade', {
        ...s.options,
        level: q.level,
        question,
        keyPoints: follow ? [] : q.keyPoints,
        passages: await passagesFor(q, question),
        answer: follow ? r.followAnswer : r.answer,
        earlier: follow ? { question: q.question, answer: r.answer } : null
      });
      if (res?.grade) r[follow ? 'followGrade' : 'grade'] = res.grade;
      else showToast('Chưa chấm được lúc này, bấm "Chấm lại" sau ít phút.', 5000);
      save(s);
    });
  }

  async function closing() {
    const s = session;
    const rounds = s.questions
      .map((q, i) => {
        const r = s.rounds[i];
        const gaps = [...(r.grade?.missing || []), ...(r.grade?.wrong || []), ...(r.followGrade?.missing || []), ...(r.followGrade?.wrong || [])];
        return r.skipped || r.grade ? { level: q.level, question: q.question, score: r.skipped ? null : roundScore(r), gaps } : null;
      })
      .filter(Boolean);
    if (!rounds.length) return;
    await run('Chủ tịch hội đồng đang viết nhận xét…', async () => {
      const res = await api.defense('verdict', { ...s.options, title: s.title, rounds });
      if (res?.verdict) s.verdict = res.verdict;
      else showToast('Chưa lấy được nhận xét lúc này, thử lại sau.', 5000);
      save(s);
    });
  }

  async function finish() {
    session.stage = 'verdict';
    save();
    render();
    if (!session.offline && !session.verdict) await closing();
  }

  function submit(field) {
    const r = round();
    const text = String(r[field === 'answer' ? 'draft' : 'followDraft'] || '').trim();
    if (!text) return showToast('Hãy nhập câu trả lời trước.');
    r[field === 'answer' ? 'answer' : 'followAnswer'] = text;
    delete r[field === 'answer' ? 'draft' : 'followDraft'];
    save();
    if (session.offline) return render();
    return mark(field !== 'answer');
  }

  function download() {
    const url = URL.createObjectURL(new Blob([sessionReport(session)], { type: 'text/markdown;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `phan-bien-${(session.title || 'de-tai').replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 60)}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function startOver() {
    if (session?.stage !== 'verdict' && session?.rounds.some((r) => r.answer !== undefined) && !window.confirm('Bỏ phiên đang làm dở để bắt đầu phiên mới?')) return;
    try {
      localStorage.removeItem(STORE + doc.id);
    } catch {
      // nothing to remove
    }
    sessions.delete(doc.id);
    session = null;
    failure = '';
    render();
  }

  const actions = {
    begin: () => {
      session.stage = 'ask';
      save();
      render();
    },
    answer: () => submit('answer'),
    follow: () => submit('follow'),
    'follow-skip': () => {
      round().followSkipped = true;
      save();
      render();
    },
    regrade: () => mark(false),
    'regrade-follow': () => mark(true),
    hint: () => {
      round().hint = true;
      save();
      render();
    },
    skip: () => {
      round().skipped = true;
      save();
      render();
    },
    next: () => {
      if (session.at >= session.questions.length - 1) return finish();
      session.at += 1;
      failure = '';
      save();
      render();
      body.scrollTop = 0;
    },
    finish,
    verdict: closing,
    copy: async () => {
      try {
        await navigator.clipboard.writeText(sessionReport(session));
        showToast('Đã sao chép biên bản phản biện.');
      } catch {
        showToast('Trình duyệt không cho sao chép, hãy dùng nút tải xuống.');
      }
    },
    download,
    new: startOver
  };

  body.addEventListener('click', (e) => {
    const page = e.target.closest('[data-page]');
    if (page) {
      close();
      jumpToPage(Number(page.dataset.page));
      return showToast('Mở lại "Phản biện & vấn đáp" trong công cụ AI để tiếp tục.', 4000);
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act && Object.hasOwn(actions, act) && !busy()) actions[act]();
  });
  body.addEventListener('input', (e) => {
    const field = e.target.dataset?.draft;
    if (!field || !session) return;
    round()[field] = e.target.value;
    clearTimeout(saveTimer);
    const s = session;
    saveTimer = setTimeout(() => save(s), 400);
  });
  body.addEventListener('keydown', (e) => {
    const field = e.target.dataset?.draft;
    if (field && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !busy()) {
      e.preventDefault();
      submit(field === 'draft' ? 'answer' : 'follow');
    }
  });
  body.addEventListener('submit', (e) => {
    e.preventDefault();
    if (e.target.dataset.form === 'setup' && !busy()) start(Object.fromEntries(new FormData(e.target)));
  });
  newButton.addEventListener('click', () => {
    if (!busy()) startOver();
  });

  function open(activeDoc) {
    doc = activeDoc;
    session = sessions.get(doc.id) || readJson(STORE + doc.id);
    if (!session?.questions?.length) session = null;
    else sessions.set(doc.id, session);
    failure = '';
    modal.classList.remove('hidden');
    render();
  }

  function close() {
    modal.classList.add('hidden');
    save();
  }

  return { open, close };
}
