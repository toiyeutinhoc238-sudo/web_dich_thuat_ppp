// Admin panel (read-only). Visible only when the server marks the signed-in user as admin (isAdmin).
// Every request goes to /api/admin/*, which the server rejects with 403 for everyone else.
import { getSavedSessionToken } from './api.js';
import { languageName } from './lang-names.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d) ? '—' : d.toLocaleString('vi-VN', { hour12: false });
};

async function adminFetch(url, asBlob = false) {
  const token = getSavedSessionToken();
  const res = await fetch(url, { credentials: 'same-origin', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Lỗi ${res.status}`);
  }
  return asBlob ? res.blob() : res.json();
}

let overlay = null;
let usersCache = [];
let view = { level: 'users', user: null, docs: [] };

function ensureStyles() {
  if (document.getElementById('adminStyles')) return;
  const st = document.createElement('style');
  st.id = 'adminStyles';
  st.textContent = `
  .adm-btn{display:flex;align-items:center;gap:8px;width:100%;margin:0 0 8px;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg-surface-subtle);color:var(--accent);font:600 13px inherit;cursor:pointer}
  .adm-btn:hover{background:var(--bg-hover)}
  .adm-ov{position:fixed;inset:0;z-index:200;background:rgba(15,20,35,.55);display:flex;align-items:center;justify-content:center;padding:20px}
  .adm-card{background:var(--bg-surface);color:var(--text-primary);width:min(1100px,100%);height:min(86vh,900px);border-radius:12px;display:flex;flex-direction:column;box-shadow:0 20px 60px rgba(0,0,0,.35);overflow:hidden}
  .adm-head{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--border)}
  .adm-head h2{margin:0;font-size:16px;flex:1}
  .adm-x,.adm-back{border:1px solid var(--border);background:var(--bg-surface-subtle);color:var(--text-primary);border-radius:6px;padding:5px 10px;cursor:pointer;font:inherit}
  .adm-body{flex:1;overflow:auto;padding:14px 18px}
  .adm-tools{display:flex;gap:10px;align-items:center;margin-bottom:10px;flex-wrap:wrap}
  .adm-tools input{flex:1;min-width:200px;padding:7px 10px;border:1px solid var(--border);border-radius:6px;background:var(--bg-surface);color:var(--text-primary);font:inherit}
  .adm-stat{color:var(--text-muted);font-size:13px}
  .adm-tbl{width:100%;border-collapse:collapse;font-size:13px}
  .adm-tbl th{text-align:left;font-weight:600;color:var(--text-muted);padding:7px 8px;border-bottom:1px solid var(--border);white-space:nowrap}
  .adm-tbl td{padding:8px;border-bottom:1px solid var(--border);vertical-align:top}
  .adm-tbl tr.adm-row{cursor:pointer}.adm-tbl tr.adm-row:hover{background:var(--bg-hover)}
  .adm-av{width:26px;height:26px;border-radius:50%;vertical-align:middle;margin-right:8px;background:var(--bg-active)}
  .adm-meta{display:flex;flex-wrap:wrap;gap:6px 16px;font-size:13px;color:var(--text-muted);margin-bottom:12px}
  .adm-meta b{color:var(--text-primary);font-weight:600}
  .adm-blocks{display:grid;grid-template-columns:1fr 1fr;gap:0;border:1px solid var(--border);border-radius:8px;overflow:hidden}
  .adm-blocks>div{padding:8px 10px;border-bottom:1px solid var(--border);font-size:13px;line-height:1.5;white-space:pre-wrap;word-break:break-word}
  .adm-blocks>div:nth-child(odd){border-right:1px solid var(--border)}
  .adm-blocks .adm-h{background:var(--bg-surface-subtle);font-weight:600;color:var(--text-muted);position:sticky;top:0}
  .adm-tag{display:inline-block;font-size:11px;color:var(--text-muted);border:1px solid var(--border);border-radius:4px;padding:0 5px;margin-bottom:3px}
  .adm-err{color:#b3261e;padding:20px}
  .adm-link{color:var(--accent);cursor:pointer;text-decoration:underline;background:none;border:0;font:inherit;padding:0}
  `;
  document.head.appendChild(st);
}

function close() {
  overlay?.remove();
  overlay = null;
}

function frame(title, back) {
  overlay.innerHTML = `<div class="adm-card" role="dialog" aria-label="Quản trị">
    <div class="adm-head">${back ? '<button class="adm-back" data-a="back">← Quay lại</button>' : ''}<h2>${esc(title)}</h2><button class="adm-x" data-a="close">Đóng ✕</button></div>
    <div class="adm-body" id="admBody"><div class="adm-stat">Đang tải…</div></div></div>`;
  return overlay.querySelector('#admBody');
}

function langName(c) {
  return c ? languageName(c, 'vi') : '—';
}

async function showUsers() {
  view = { level: 'users', user: null, docs: [] };
  const body = frame('Quản trị — Người dùng');
  try {
    const data = await adminFetch('/api/admin/users');
    usersCache = data.users || [];
    const totalDocs = usersCache.reduce((a, u) => a + (u.docCount || 0), 0);
    const draw = (q = '') => {
      const ql = q.trim().toLowerCase();
      const list = usersCache.filter((u) => !ql || `${u.name} ${u.email}`.toLowerCase().includes(ql));
      body.querySelector('#admRows').innerHTML = list
        .map((u) => `<tr class="adm-row" data-sub="${esc(u.sub)}">
          <td>${u.picture ? `<img class="adm-av" src="${esc(u.picture)}" referrerpolicy="no-referrer" alt="">` : '<span class="adm-av" style="display:inline-block"></span>'}${esc(u.name)}</td>
          <td>${esc(u.email)}</td><td>${fmt(u.createdAt)}</td><td>${fmt(u.lastLoginAt)}</td>
          <td>${u.docCount}</td><td>${u.runsToday}/${data.dailyLimit}</td><td>${u.runsTotal ?? '—'}</td><td>${fmt(u.lastDocAt)}</td></tr>`)
        .join('') || '<tr><td colspan="8" class="adm-stat">Không có người dùng phù hợp.</td></tr>';
    };
    body.innerHTML = `<div class="adm-tools"><input id="admQ" placeholder="Tìm theo tên hoặc email…">
      <span class="adm-stat"><b>${usersCache.length}</b> người dùng · <b>${totalDocs}</b> tài liệu đã lưu · lưu trữ: ${esc(data.storage?.engine || '')}</span></div>
      <table class="adm-tbl"><thead><tr><th>Tên</th><th>Email</th><th>Tham gia</th><th>Đăng nhập gần nhất</th><th>Tài liệu</th><th>Lượt dịch hôm nay</th><th>Tổng lượt dịch</th><th>Tài liệu gần nhất</th></tr></thead><tbody id="admRows"></tbody></table>
      ${data.storage?.engine !== 'mongodb' ? '<p class="adm-stat">Lưu ý: máy chủ đang dùng lưu trữ cục bộ (không có MongoDB) nên dữ liệu có thể mất khi máy chủ khởi động lại.</p>' : ''}`;
    draw();
    body.querySelector('#admQ').addEventListener('input', (e) => draw(e.target.value));
    body.querySelector('#admRows').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-sub]');
      if (tr) showUserDocs(tr.dataset.sub);
    });
  } catch (err) {
    body.innerHTML = `<div class="adm-err">${esc(err.message)}</div>`;
  }
}

async function showUserDocs(sub) {
  const u = usersCache.find((x) => x.sub === sub) || { sub, name: sub, email: '' };
  view = { level: 'docs', user: u, docs: [] };
  const body = frame(`${u.name} — ${u.email}`, true);
  try {
    const { documents } = await adminFetch(`/api/admin/users/${encodeURIComponent(sub)}/documents`);
    view.docs = documents;
    body.innerHTML = `<div class="adm-meta"><span>Tài liệu: <b>${documents.length}</b></span><span>Đăng nhập gần nhất: <b>${fmt(u.lastLoginAt)}</b></span><span>Lượt dịch hôm nay: <b>${u.runsToday ?? 0}</b></span></div>
      <table class="adm-tbl"><thead><tr><th>Tiêu đề</th><th>File</th><th>Trang</th><th>Ngôn ngữ</th><th>Chuyên ngành</th><th>Số khối</th><th>Cập nhật</th></tr></thead><tbody>
      ${documents.map((d) => `<tr class="adm-row" data-id="${esc(d.id)}"><td>${esc(d.title)}</td><td>${esc(d.fileName)}</td><td>${d.pages ?? '—'}</td><td>${esc(langName(d.sourceLang))} → ${esc(langName(d.targetLang))}</td><td>${esc(d.domain)}</td><td>${d.blockCount}</td><td>${fmt(d.updatedAt)}</td></tr>`).join('') || '<tr><td colspan="7" class="adm-stat">Người dùng này chưa lưu tài liệu nào.</td></tr>'}
      </tbody></table>`;
    body.querySelector('tbody').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr) showDoc(sub, tr.dataset.id);
    });
  } catch (err) {
    body.innerHTML = `<div class="adm-err">${esc(err.message)}</div>`;
  }
}

async function showDoc(sub, docId) {
  view.level = 'doc';
  const body = frame('Chi tiết tài liệu', true);
  try {
    const { document: d } = await adminFetch(`/api/admin/users/${encodeURIComponent(sub)}/documents/${encodeURIComponent(docId)}`);
    const blocks = Array.isArray(d.blocks) ? d.blocks : [];
    const shown = blocks.slice(0, 400);
    body.innerHTML = `<div class="adm-meta">
      <span>Tiêu đề: <b>${esc(d.title)}</b></span><span>File: <b>${esc(d.sourceMeta?.fileName || '—')}</b></span>
      <span>Trang: <b>${d.sourceMeta?.pages ?? '—'}</b></span><span>Ngôn ngữ: <b>${esc(langName(d.sourceLang))} → ${esc(langName(d.targetLang))}</b></span>
      <span>Chuyên ngành: <b>${esc(d.domain)}</b></span><span>Văn phong: <b>${esc(d.tone)}</b></span>
      <span>Cập nhật: <b>${fmt(d.updatedAt)}</b></span><span>Số khối: <b>${blocks.length}</b></span>
      <button class="adm-link" id="admPdf">Tải PDF gốc</button></div>
      <div class="adm-blocks"><div class="adm-h">Bản gốc</div><div class="adm-h">Bản dịch</div>
      ${shown.map((b) => `<div><span class="adm-tag">${esc(b.type || '')}</span><br>${esc(b.source || '')}</div><div>${esc(b.translated || '')}</div>`).join('')}</div>
      ${blocks.length > shown.length ? `<p class="adm-stat">Hiển thị ${shown.length}/${blocks.length} khối đầu.</p>` : ''}`;
    body.querySelector('#admPdf').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.textContent = 'Đang tải…';
      try {
        const blob = await adminFetch(`/api/admin/users/${encodeURIComponent(sub)}/documents/${encodeURIComponent(docId)}/pdf`, true);
        window.open(URL.createObjectURL(blob), '_blank');
        btn.textContent = 'Tải PDF gốc';
      } catch (err) {
        btn.textContent = err.message;
      }
    });
  } catch (err) {
    body.innerHTML = `<div class="adm-err">${esc(err.message)}</div>`;
  }
}

function open() {
  ensureStyles();
  close();
  overlay = document.createElement('div');
  overlay.className = 'adm-ov';
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) return close();
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'close') close();
    if (a === 'back') {
      if (view.level === 'doc') showUserDocs(view.user.sub);
      else showUsers();
    }
  });
  document.body.appendChild(overlay);
  showUsers();
}

/** Call whenever the signed-in user changes: shows the admin button only for the admin account. */
export function syncAdminButton(user) {
  const existing = document.getElementById('admOpenBtn');
  if (!user?.isAdmin) {
    existing?.remove();
    return;
  }
  if (existing) return;
  const card = document.getElementById('authCard');
  if (!card) return;
  ensureStyles();
  const btn = document.createElement('button');
  btn.id = 'admOpenBtn';
  btn.className = 'adm-btn';
  btn.textContent = '🛡 Quản trị — người dùng & tài liệu';
  btn.addEventListener('click', open);
  card.parentNode.insertBefore(btn, card);
}
