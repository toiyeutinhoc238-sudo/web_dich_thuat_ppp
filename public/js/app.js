import { api } from './api.js';
import { escapeHtml, renderLatex, renderRichAcademicText } from './math-renderer.js';
import {
  getSavedApiKey,
  saveApiKey,
  getSavedModel,
  saveModel,
  hasConfiguredApiKey,
  testGeminiConnection
} from './gemini-client.js';
import { extractDocxFile } from './doc-extractor.js';
import { extractPdfWithVisualLayout, fitOverlayText } from './pdf-layout-engine.js';
import { LANGUAGES_19, runQualityAudit } from './rosettex-pipeline.js';

const state = {
  user: null,
  storageEngine: 'local-json',
  storageDb: 'local',
  googleClientId: '',
  folders: [],
  documents: [],
  glossary: [],
  activeFolderId: 'all',
  activeDoc: null,
  inputMode: 'document', // 'document' | 'paste'
  syncScroll: true,
  searchQuery: '',
  glossaryFilter: '',
  readingSize: 16,
  pdfZoom: 1,
  pdfViewMode: 'visual', // 'visual' (original PDF canvas + styled overlays) | 'text' (structured paragraphs)
  pdfVisualCache: new Map(), // docId -> [{ pageNum, width, height, aspectRatio, imageUrl }]
  editingBlockId: null,
  selectedPhrase: '',
  aiBlockOriginals: new Map() // blockId -> original AI translation before manual edit
};

// DOM References
const $ = (id) => document.getElementById(id);

const els = {
  appShell: $('appShell'),
  sidebar: $('sidebar'),
  sidebarBackdrop: $('sidebarBackdrop'),
  toggleSidebarBtn: $('toggleSidebarBtn'),
  closeSidebarBtn: $('closeSidebarBtn'),
  newDocBtn: $('newDocBtn'),
  historySearchInput: $('historySearchInput'),
  addFolderBtn: $('addFolderBtn'),
  folderList: $('folderList'),
  historyList: $('historyList'),
  docCountPill: $('docCountPill'),
  sidebarGlossaryBtn: $('sidebarGlossaryBtn'),
  sidebarGlossaryCount: $('sidebarGlossaryCount'),
  toolbarGlossaryCount: $('toolbarGlossaryCount'),
  authSignedOutBox: $('authSignedOutBox'),
  authSignedInBox: $('authSignedInBox'),
  googleSignInSlot: $('googleSignInSlot'),
  authUserAvatar: $('authUserAvatar'),
  authUserName: $('authUserName'),
  authUserEmail: $('authUserEmail'),
  logoutBtn: $('logoutBtn'),
  engineStatusBadge: $('engineStatusBadge'),
  engineStatusText: $('engineStatusText'),
  openApiSettingsBtn: $('openApiSettingsBtn'),
  apiBtnLabel: $('apiBtnLabel'),
  apiSettingsModal: $('apiSettingsModal'),
  closeApiSettingsBtn: $('closeApiSettingsBtn'),
  apiSettingsForm: $('apiSettingsForm'),
  geminiApiKeyInput: $('geminiApiKeyInput'),
  geminiModelSelect: $('geminiModelSelect'),
  apiTestStatus: $('apiTestStatus'),
  testApiKeyBtn: $('testApiKeyBtn'),
  clearApiKeyBtn: $('clearApiKeyBtn'),

  docTitleInput: $('docTitleInput'),
  docMetaChips: $('docMetaChips'),
  modeDocumentBtn: $('modeDocumentBtn'),
  modePasteBtn: $('modePasteBtn'),
  openUploadBtn: $('openUploadBtn'),
  openSummaryBtn: $('openSummaryBtn'),
  exportDropdown: $('exportDropdown'),
  exportMenuBtn: $('exportMenuBtn'),
  exportMenu: $('exportMenu'),
  toggleFontBtn: $('toggleFontBtn'),
  toggleThemeBtn: $('toggleThemeBtn'),

  sourceLangSelect: $('sourceLangSelect'),
  targetLangSelect: $('targetLangSelect'),
  swapLangBtn: $('swapLangBtn'),
  domainSelect: $('domainSelect'),
  toneSelect: $('toneSelect'),
  openGlossaryBtn: $('openGlossaryBtn'),
  openAuditBtn: $('openAuditBtn'),
  auditBadgeText: $('auditBadgeText'),
  auditDrawer: $('auditDrawer'),
  closeAuditDrawerBtn: $('closeAuditDrawerBtn'),
  auditDrawerBody: $('auditDrawerBody'),
  rerunAuditBtn: $('rerunAuditBtn'),
  syncScrollCheckbox: $('syncScrollCheckbox'),
  translateBtn: $('translateBtn'),

  mobilePaneTabs: $('mobilePaneTabs'),
  workspace: $('workspace'),
  sourcePaneWrapper: $('sourcePaneWrapper'),
  targetPaneWrapper: $('targetPaneWrapper'),
  splitResizer: $('splitResizer'),
  sourcePane: $('sourcePane'),
  targetPane: $('targetPane'),
  pasteEditorPane: $('pasteEditorPane'),
  pasteTextarea: $('pasteTextarea'),
  pasteWordCount: $('pasteWordCount'),
  clearPasteBtn: $('clearPasteBtn'),
  parseAndTranslatePasteBtn: $('parseAndTranslatePasteBtn'),

  sourceLangBadge: $('sourceLangBadge'),
  targetLangBadge: $('targetLangBadge'),
  pdfViewSwitch: $('pdfViewSwitch'),
  pdfVisualModeBtn: $('pdfVisualModeBtn'),
  pdfTextModeBtn: $('pdfTextModeBtn'),
  sourceStats: $('sourceStats'),
  saveIndicator: $('saveIndicator'),
  copyTranslationBtn: $('copyTranslationBtn'),
  fontMinusBtn: $('fontMinusBtn'),
  fontPlusBtn: $('fontPlusBtn'),

  dragOverlay: $('dragOverlay'),
  pdfLoadingOverlay: $('pdfLoadingOverlay'),
  loaderTitle: $('loaderTitle'),
  loaderSubtitle: $('loaderSubtitle'),
  loaderProgressBar: $('loaderProgressBar'),
  loaderSteps: $('loaderSteps'),

  uploadModal: $('uploadModal'),
  closeUploadModalBtn: $('closeUploadModalBtn'),
  modalDropzone: $('modalDropzone'),
  fileInput: $('fileInput'),
  urlImportForm: $('urlImportForm'),
  paperUrlInput: $('paperUrlInput'),

  summaryDrawer: $('summaryDrawer'),
  closeSummaryDrawerBtn: $('closeSummaryDrawerBtn'),
  summaryDrawerBody: $('summaryDrawerBody'),
  copySummaryBtn: $('copySummaryBtn'),

  glossaryDrawer: $('glossaryDrawer'),
  closeGlossaryDrawerBtn: $('closeGlossaryDrawerBtn'),
  glossaryForm: $('glossaryForm'),
  glossarySourceInput: $('glossarySourceInput'),
  glossaryModeSelect: $('glossaryModeSelect'),
  glossaryDomainSelect: $('glossaryDomainSelect'),
  glossaryTargetWrap: $('glossaryTargetWrap'),
  glossaryTargetInput: $('glossaryTargetInput'),
  glossaryFilterInput: $('glossaryFilterInput'),
  glossaryList: $('glossaryList'),
  applyGlossaryRetranslateBtn: $('applyGlossaryRetranslateBtn'),

  selectionPopover: $('selectionPopover'),
  popoverDomain: $('popoverDomain'),
  popoverTermTitle: $('popoverTermTitle'),
  popoverDefinition: $('popoverDefinition'),
  popoverUsage: $('popoverUsage'),
  closePopoverBtn: $('closePopoverBtn'),
  popoverPinKeepBtn: $('popoverPinKeepBtn'),
  popoverPinCustomBtn: $('popoverPinCustomBtn'),

  toastContainer: $('toastContainer')
};

/* ==========================================================================
   UTILITIES
   ========================================================================== */
function showToast(msg, duration = 2600) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

function countWordsAndChars(text) {
  const clean = String(text || '').trim();
  const words = clean ? clean.split(/\s+/).filter(Boolean).length : 0;
  return { words, chars: clean.length };
}

function formatRelativeTime(iso) {
  if (!iso) return 'Vừa xong';
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Vừa xong';
  if (mins < 60) return `${mins} phút trước`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} giờ trước`;
  const days = Math.floor(hrs / 24);
  return `${days} ngày trước`;
}

function sourceTypeLabel(type) {
  const map = {
    'pdf-2col': 'PDF 2 cột',
    pdf: 'PDF',
    tex: 'LaTeX (.tex)',
    docx: 'DOCX',
    arxiv: 'arXiv',
    doi: 'DOI',
    md: 'Markdown',
    txt: 'TXT',
    text: 'Văn bản'
  };
  return map[type] || 'Tài liệu';
}

function getAllSourceText(doc) {
  if (!doc || !Array.isArray(doc.blocks)) return '';
  return doc.blocks
    .map((b) => {
      if (b.type === 'table' && b.source) {
        return [...(b.source.headers || []), ...(b.source.rows || []).flat()].join(' ');
      }
      return b.source || '';
    })
    .join('\n\n');
}

function setSaveStatus(status) {
  if (status === 'saving') {
    els.saveIndicator.textContent = 'Đang lưu...';
    els.saveIndicator.style.color = 'var(--text-muted)';
  } else if (state.storageEngine === 'mongodb') {
    els.saveIndicator.textContent = `Đã đồng bộ MongoDB (${state.storageDb})`;
    els.saveIndicator.style.color = 'var(--success)';
  } else {
    els.saveIndicator.textContent = 'Đã lưu lịch sử';
    els.saveIndicator.style.color = 'var(--success)';
  }
}

/* ==========================================================================
   HEAVY PDF MULTI-STAGE LOADING ANIMATION
   ========================================================================== */
async function runHeavyLoader(title, subtitle, asyncTask) {
  els.loaderTitle.textContent = title;
  els.loaderSubtitle.textContent = subtitle;
  els.pdfLoadingOverlay.classList.remove('hidden');

  const steps = [...els.loaderSteps.querySelectorAll('li')];
  const updateStage = (stageIdx, minPct) => {
    const curPct = parseFloat(els.loaderProgressBar.style.width || '0');
    if (minPct > curPct) els.loaderProgressBar.style.width = `${minPct}%`;
    steps.forEach((li, i) => {
      li.classList.toggle('done', i < stageIdx);
      li.classList.toggle('active', i === stageIdx);
    });
  };

  els.loaderProgressBar.style.width = '10%';
  updateStage(0, 12);
  const t1 = setTimeout(() => updateStage(1, 24), 450);
  const t2 = setTimeout(() => updateStage(2, 34), 1000);
  const t3 = setTimeout(() => updateStage(3, 42), 1800);

  try {
    const [result] = await Promise.all([
      asyncTask(),
      new Promise((r) => setTimeout(r, 1280))
    ]);
    updateStage(4, 100);
    await new Promise((r) => setTimeout(r, 180));
    return result;
  } finally {
    clearTimeout(t1);
    clearTimeout(t2);
    clearTimeout(t3);
    els.pdfLoadingOverlay.classList.add('hidden');
  }
}

/* ==========================================================================
   SIDEBAR RENDERING (Folders & History)
   ========================================================================== */
function renderFolders() {
  els.folderList.innerHTML = '';
  for (const folder of state.folders) {
    const count =
      folder.id === 'all'
        ? state.documents.length
        : state.documents.filter((d) => d.folderId === folder.id).length;

    const li = document.createElement('li');
    li.className = `folder-item ${state.activeFolderId === folder.id ? 'active' : ''}`;
    li.innerHTML = `
      <span class="folder-item-left">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
        <span class="folder-name">${escapeHtml(folder.name)}</span>
      </span>
      <span class="folder-count">${count}</span>
    `;
    li.addEventListener('click', () => {
      state.activeFolderId = folder.id;
      renderFolders();
      renderHistory();
    });
    els.folderList.appendChild(li);
  }
}

function renderHistory() {
  const q = state.searchQuery.trim().toLowerCase();
  const filtered = state.documents.filter((d) => {
    const inFolder = state.activeFolderId === 'all' || d.folderId === state.activeFolderId;
    const matchQuery =
      !q ||
      (d.title || '').toLowerCase().includes(q) ||
      (d.sourceMeta?.citationId || '').toLowerCase().includes(q);
    return inFolder && matchQuery;
  });

  els.docCountPill.textContent = String(filtered.length);
  els.historyList.innerHTML = '';

  if (filtered.length === 0) {
    els.historyList.innerHTML = `<li style="padding:14px 10px;color:var(--text-muted);font-size:12.5px;text-align:center;">Chưa có tài liệu phù hợp</li>`;
    return;
  }

  for (const doc of filtered) {
    const li = document.createElement('li');
    li.className = `history-item ${state.activeDoc?.id === doc.id ? 'active' : ''}`;
    li.innerHTML = `
      <div class="history-title">${escapeHtml(doc.title)}</div>
      <div class="history-meta">
        <span class="type-tag">${escapeHtml(sourceTypeLabel(doc.sourceType))}</span>
        <span>${escapeHtml((doc.sourceLang || 'AUTO').toUpperCase())} → ${escapeHtml((doc.targetLang || 'VI').toUpperCase())}</span>
        <span>· ${formatRelativeTime(doc.updatedAt)}</span>
      </div>
      <button class="history-delete" title="Xóa tài liệu khỏi lịch sử" aria-label="Xóa">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
        </svg>
      </button>
    `;

    li.addEventListener('click', (e) => {
      if (e.target.closest('.history-delete')) return;
      selectDocument(doc);
      els.appShell.classList.remove('sidebar-mobile-open');
    });

    li.querySelector('.history-delete').addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        await api.deleteDocument(doc.id);
        state.documents = state.documents.filter((d) => d.id !== doc.id);
        if (state.activeDoc?.id === doc.id) {
          state.activeDoc = state.documents[0] || null;
        }
        renderAll();
        showToast('Đã xóa tài liệu khỏi lịch sử');
      } catch (err) {
        showToast(`Lỗi xóa: ${err.message}`);
      }
    });

    els.historyList.appendChild(li);
  }
}

/* ==========================================================================
   BILINGUAL WORKSPACE RENDERING (Preserved Tables, Citations, LaTeX, Editing)
   ========================================================================== */
function renderTableHtml(tbl, highlightGlossary = false) {
  if (!tbl || !Array.isArray(tbl.headers)) return '';
  const ths = tbl.headers
    .map((h) => `<th>${renderRichAcademicText(h, state.glossary, highlightGlossary)}</th>`)
    .join('');
  const trs = (tbl.rows || [])
    .map(
      (row) =>
        `<tr>${row
          .map((cell) => `<td>${renderRichAcademicText(cell, state.glossary, highlightGlossary)}</td>`)
          .join('')}</tr>`
    )
    .join('');
  return `<div class="academic-table-wrap"><table class="academic-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

function renderBlockInner(block, side) {
  const value = side === 'source' ? block.source : (block.translated || block.source);
  const isTarget = side === 'target';

  if (block.type === 'math') {
    return `<span class="math-display-label">LaTeX</span>${renderLatex(value, true)}`;
  }

  if (block.type === 'table') {
    return renderTableHtml(value, isTarget);
  }

  // Inline editing mode for target text blocks
  if (isTarget && state.editingBlockId === block.id) {
    return `
      <div class="block-actions">
        <button class="block-action-btn" data-action="save-edit">Lưu (Ctrl+Enter)</button>
        <button class="block-action-btn" data-action="cancel-edit">Hủy</button>
      </div>
      <textarea class="block-inline-editor" id="inlineEditor_${block.id}">${escapeHtml(value)}</textarea>
    `;
  }

  const actionsHtml = isTarget
    ? `<div class="block-actions">
         ${block.edited ? '<span class="edited-tag">Đã sửa</span>' : ''}
         <button class="block-action-btn" data-action="edit-block">Chỉnh sửa</button>
         ${block.edited ? '<button class="block-action-btn" data-action="reset-block">Khôi phục AI</button>' : ''}
       </div>`
    : '';

  return `${actionsHtml}${renderRichAcademicText(value, state.glossary, isTarget)}`;
}

function attachBlockInteractions(el, block, side) {
  // Cross-pane aligned block hover highlight
  el.addEventListener('mouseenter', () => {
    document
      .querySelectorAll(`.doc-block[data-block-id="${block.id}"]`)
      .forEach((n) => n.classList.add('paired-hover'));
  });
  el.addEventListener('mouseleave', () => {
    document
      .querySelectorAll(`.doc-block[data-block-id="${block.id}"]`)
      .forEach((n) => n.classList.remove('paired-hover'));
  });

  if (side !== 'target' || block.type === 'math' || block.type === 'table') return;

  // Double-click any translated text block to edit inline
  el.addEventListener('dblclick', () => {
    if (state.editingBlockId !== block.id) {
      startInlineEdit(block);
    }
  });

  // Action buttons
  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'edit-block') {
      startInlineEdit(block);
    } else if (action === 'cancel-edit') {
      state.editingBlockId = null;
      renderWorkspacePanes();
    } else if (action === 'save-edit') {
      await commitInlineEdit(block);
    } else if (action === 'reset-block') {
      const orig = state.aiBlockOriginals.get(block.id);
      if (orig !== undefined) {
        block.translated = orig;
      }
      block.edited = false;
      renderWorkspacePanes();
      await persistActiveDocument();
      showToast('Đã khôi phục bản dịch AI gốc');
    }
  });

  if (state.editingBlockId === block.id) {
    const ta = el.querySelector('.block-inline-editor');
    if (ta) {
      setTimeout(() => {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }, 0);
      ta.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          commitInlineEdit(block);
        } else if (e.key === 'Escape') {
          state.editingBlockId = null;
          renderWorkspacePanes();
        }
      });
    }
  }
}

function startInlineEdit(block) {
  if (!state.aiBlockOriginals.has(block.id)) {
    state.aiBlockOriginals.set(block.id, block.translated);
  }
  state.editingBlockId = block.id;
  renderWorkspacePanes();
}

async function commitInlineEdit(block) {
  const ta = document.getElementById(`inlineEditor_${block.id}`);
  if (!ta) return;
  const newVal = ta.value.trim();
  if (newVal && newVal !== block.translated) {
    block.translated = newVal;
    block.edited = true;
  }
  state.editingBlockId = null;
  renderWorkspacePanes();
  await persistActiveDocument();
  showToast('Đã lưu chỉnh sửa vào lịch sử');
}

function renderWorkspacePanes() {
  const doc = state.activeDoc;
  if (!doc) {
    els.docTitleInput.value = '';
    els.docMetaChips.innerHTML = `<span class="meta-chip">Sẵn sàng nhận PDF · .TEX · DOCX · Markdown</span>`;
    els.sourceStats.textContent = '0 từ · 0 ký tự';
    els.pdfViewSwitch.classList.add('hidden');
    els.sourcePane.classList.remove('pdf-visual-mode');
    els.targetPane.classList.remove('pdf-visual-mode');
    els.sourcePane.innerHTML = `
      <div class="empty-workspace-card">
        <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" stroke-width="1.6">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" /><path d="M12 18v-6" /><path d="m9 15 3-3 3 3" />
        </svg>
        <h3>Bắt đầu dịch tài liệu học thuật</h3>
        <p>Kéo thả trực tiếp file <strong>PDF (giữ nguyên style gốc)</strong>, mã nguồn <strong>LaTeX (.tex)</strong>, <strong>DOCX</strong>, <strong>Markdown</strong>, hoặc dán liên kết arXiv / DOI vào đây.</p>
        <div class="empty-workspace-actions">
          <button class="btn-primary" id="emptyUploadBtn">Tải file / Dán link</button>
          <button class="btn-outline" id="emptyPasteBtn">Dán văn bản trực tiếp</button>
        </div>
      </div>
    `;
    els.targetPane.innerHTML = `
      <div class="empty-workspace-card">
        <h3>Bản dịch học thuật song ngữ</h3>
        <p>Bản dịch giữ nguyên bố cục, kiểu chữ, bảng biểu, trích dẫn và công thức LaTeX sẽ hiển thị đối chiếu song song tại đây sau khi bạn tải tài liệu lên.</p>
      </div>
    `;
    els.sourcePane.querySelector('#emptyUploadBtn')?.addEventListener('click', () => els.uploadModal.classList.remove('hidden'));
    els.sourcePane.querySelector('#emptyPasteBtn')?.addEventListener('click', () => setInputMode('paste'));
    return;
  }

  // Update header metadata
  els.docTitleInput.value = doc.title || '';
  els.sourceLangSelect.value = doc.sourceLang || 'auto';
  els.targetLangSelect.value = doc.targetLang || 'vi';
  els.domainSelect.value = doc.domain || 'cs-ai';
  els.toneSelect.value = doc.tone || 'formal';

  els.sourceLangBadge.textContent = (doc.sourceLang || 'AUTO').toUpperCase();
  els.targetLangBadge.textContent = (doc.targetLang || 'VI').toUpperCase();

  const meta = doc.sourceMeta || {};
  els.docMetaChips.innerHTML = `
    <span class="meta-chip accent">${escapeHtml(sourceTypeLabel(doc.sourceType))}</span>
    ${meta.pages ? `<span class="meta-chip">${meta.pages} trang</span>` : ''}
    ${meta.layout === '2-column' ? `<span class="meta-chip">Bố cục 2 cột</span>` : ''}
    <span class="meta-chip">Bảo toàn LaTeX & Bảng</span>
  `;

  // Word/Char count
  const { words, chars } = countWordsAndChars(getAllSourceText(doc));
  els.sourceStats.textContent = `${words.toLocaleString('vi-VN')} từ · ${chars.toLocaleString('vi-VN')} ký tự`;

  // Check if this document has original high-DPI PDF visual pages cached
  const visualPages = state.pdfVisualCache.get(doc.id);
  const hasVisual = Boolean(visualPages && visualPages.length > 0);
  els.pdfViewSwitch.classList.toggle('hidden', !hasVisual);
  els.pdfVisualModeBtn.classList.toggle('active', state.pdfViewMode === 'visual');
  els.pdfTextModeBtn.classList.toggle('active', state.pdfViewMode === 'text');

  if (hasVisual && state.pdfViewMode === 'visual') {
    renderVisualPdfPanes(doc, visualPages);
    refreshQualityAuditBadge();
    return;
  }

  els.sourcePane.classList.remove('pdf-visual-mode');
  els.targetPane.classList.remove('pdf-visual-mode');

  // Render aligned blocks on both panes (Structured Academic Text Mode)
  els.sourcePane.innerHTML = '';
  els.targetPane.innerHTML = '';

  for (const block of doc.blocks || []) {
    const srcEl = document.createElement('div');
    srcEl.className = `doc-block block-${block.type}`;
    srcEl.dataset.blockId = block.id;
    srcEl.innerHTML = renderBlockInner(block, 'source');
    attachBlockInteractions(srcEl, block, 'source');
    els.sourcePane.appendChild(srcEl);

    const trgEl = document.createElement('div');
    trgEl.className = `doc-block block-${block.type} ${state.editingBlockId === block.id ? 'is-editing' : ''}`;
    trgEl.dataset.blockId = block.id;
    trgEl.innerHTML = renderBlockInner(block, 'target');
    attachBlockInteractions(trgEl, block, 'target');
    els.targetPane.appendChild(trgEl);
  }

  refreshQualityAuditBadge();
}

/* ==========================================================================
   TRUE VISUAL PDF RENDERER (Original PDF Canvas + In-Place Styled Overlays)
   ========================================================================== */
function renderVisualPdfPanes(doc, visualPages) {
  els.sourcePane.classList.add('pdf-visual-mode');
  els.targetPane.classList.add('pdf-visual-mode');
  els.sourcePane.innerHTML = '';
  els.targetPane.innerHTML = '';

  const blocksByPage = new Map();
  for (const b of doc.blocks || []) {
    const p = b.pdfLayout?.page;
    if (!p) continue;
    if (!blocksByPage.has(p)) blocksByPage.set(p, []);
    blocksByPage.get(p).push(b);
  }

  const maxWidthPx = Math.round(760 * state.pdfZoom);

  for (const page of visualPages) {
    const pageBlocks = blocksByPage.get(page.pageNum) || [];

    // LEFT: Original PDF visual sheet + transparent hover hitboxes
    const srcSheet = document.createElement('div');
    srcSheet.className = 'pdf-page-sheet';
    srcSheet.style.maxWidth = `${maxWidthPx}px`;
    srcSheet.dataset.baseW = String(page.width);

    const srcImg = document.createElement('img');
    srcImg.className = 'pdf-page-bg';
    srcImg.src = page.imageUrl;
    srcImg.alt = `Trang gốc ${page.pageNum}`;
    srcSheet.appendChild(srcImg);

    const srcBadge = document.createElement('span');
    srcBadge.className = 'pdf-page-badge';
    srcBadge.textContent = `Trang ${page.pageNum} / ${visualPages.length}`;
    srcSheet.appendChild(srcBadge);

    // RIGHT: Exact same PDF visual sheet + in-place translated overlays
    const trgSheet = document.createElement('div');
    trgSheet.className = 'pdf-page-sheet';
    trgSheet.style.maxWidth = `${maxWidthPx}px`;
    trgSheet.dataset.baseW = String(page.width);

    const trgImg = document.createElement('img');
    trgImg.className = 'pdf-page-bg';
    trgImg.src = page.imageUrl;
    trgImg.alt = `Trang dịch ${page.pageNum}`;
    trgSheet.appendChild(trgImg);

    const trgBadge = document.createElement('span');
    trgBadge.className = 'pdf-page-badge';
    trgBadge.textContent = `Bản dịch · Trang ${page.pageNum} / ${visualPages.length}`;
    trgSheet.appendChild(trgBadge);

    for (const block of pageBlocks) {
      const l = block.pdfLayout;

      // Source transparent hit-box
      const srcBox = document.createElement('div');
      srcBox.className = 'pdf-source-box';
      srcBox.dataset.blockId = block.id;
      srcBox.title = 'Di chuột để đối chiếu vị trí bản dịch';
      srcBox.style.left = `${l.xPct}%`;
      srcBox.style.top = `${l.yPct}%`;
      srcBox.style.width = `${l.wPct}%`;
      srcBox.style.height = `${l.hPct}%`;
      srcBox.addEventListener('mouseenter', () => highlightPdfPair(block.id, true));
      srcBox.addEventListener('mouseleave', () => highlightPdfPair(block.id, false));
      srcSheet.appendChild(srcBox);

      // Target styled overlay box preserving original bg, text color, bold, italic, serif & align
      const trgBox = document.createElement('div');
      trgBox.className = `pdf-overlay-box ${block.edited ? 'is-edited' : ''} ${state.editingBlockId === block.id ? 'is-editing' : ''}`;
      trgBox.dataset.blockId = block.id;
      trgBox.dataset.baseFontPx = String(l.fontSizePxAtBase);
      trgBox.dataset.basePageW = String(l.basePageW);
      trgBox.dataset.isTableCell = l.isTableCell ? '1' : '0';
      trgBox.style.left = `${l.xPct}%`;
      trgBox.style.top = `${l.yPct}%`;
      trgBox.style.width = `${l.wPct}%`;
      trgBox.style.height = `${l.hPct}%`;
      trgBox.style.backgroundColor = l.bgColor || '#ffffff';
      trgBox.style.color = l.textColor || '#161b26';
      trgBox.style.fontWeight = l.isBold ? '700' : '400';
      trgBox.style.fontStyle = l.isItalic ? 'italic' : 'normal';
      trgBox.style.textAlign = l.align || 'left';
      trgBox.style.fontFamily =
        l.cssFontFamily ||
        (l.isMono
          ? 'var(--font-mono)'
          : l.isSerif
            ? 'var(--font-reading-serif)'
            : 'var(--font-reading-sans)');

      const textVal = block.translated || block.source;

      if (state.editingBlockId === block.id) {
        const ta = document.createElement('textarea');
        ta.className = 'pdf-overlay-editor';
        ta.value = textVal;
        trgBox.appendChild(ta);
        setTimeout(() => ta.focus(), 0);
        const finishEdit = async (commit) => {
          if (commit) {
            const v = ta.value.trim();
            if (v && v !== block.translated) {
              block.translated = v;
              block.edited = true;
              await persistActiveDocument();
              showToast('Đã lưu chỉnh sửa trên trang PDF');
            }
          }
          state.editingBlockId = null;
          renderWorkspacePanes();
        };
        ta.addEventListener('keydown', (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            finishEdit(true);
          } else if (e.key === 'Escape') {
            finishEdit(false);
          }
        });
        ta.addEventListener('blur', () => finishEdit(true));
      } else {
        trgBox.innerHTML = renderRichAcademicText(textVal, state.glossary, true);
        trgBox.title = 'Nhấp đúp để chỉnh sửa trực tiếp trên trang PDF · Bôi đen từ để tra cứu';
        trgBox.addEventListener('mouseenter', () => highlightPdfPair(block.id, true));
        trgBox.addEventListener('mouseleave', () => highlightPdfPair(block.id, false));
        trgBox.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          state.editingBlockId = block.id;
          renderWorkspacePanes();
        });
      }

      trgSheet.appendChild(trgBox);
    }

    els.sourcePane.appendChild(srcSheet);
    els.targetPane.appendChild(trgSheet);
  }

  // Fit overlay font sizes after DOM lays out sheet widths
  requestAnimationFrame(() => recomputePdfOverlaySizes());
}

function highlightPdfPair(blockId, active) {
  document
    .querySelectorAll(`.pdf-source-box[data-block-id="${blockId}"], .pdf-overlay-box[data-block-id="${blockId}"]`)
    .forEach((el) => el.classList.toggle('paired-hover', active));
}

function recomputePdfOverlaySizes() {
  els.targetPane.querySelectorAll('.pdf-page-sheet').forEach((sheet) => {
    const renderedW = sheet.clientWidth;
    if (!renderedW) return;
    sheet.querySelectorAll('.pdf-overlay-box').forEach((box) => {
      if (box.classList.contains('is-editing')) return;
      const baseFont = parseFloat(box.dataset.baseFontPx || '14');
      const baseW = parseFloat(box.dataset.basePageW || '1000');
      const isTableCell = box.dataset.isTableCell === '1';
      const scaledFont = Math.max(7, baseFont * (renderedW / baseW) * 0.96);
      fitOverlayText(box, scaledFont, isTableCell);
    });
  });
}

/* ==========================================================================
   SYNCHRONIZED SCROLLING (Bi-directional without jitter)
   ========================================================================== */
function setupSyncScroll() {
  let activeScrollDriver = null;
  let releaseTimer = null;

  const syncFromTo = (driver, follower, driverName) => {
    if (!state.syncScroll || state.inputMode === 'paste') return;
    if (activeScrollDriver && activeScrollDriver !== driverName) return;

    activeScrollDriver = driverName;
    clearTimeout(releaseTimer);

    const maxDriver = driver.scrollHeight - driver.clientHeight;
    const maxFollower = follower.scrollHeight - follower.clientHeight;
    if (maxDriver > 0 && maxFollower > 0) {
      const ratio = driver.scrollTop / maxDriver;
      follower.scrollTop = ratio * maxFollower;
    }

    releaseTimer = setTimeout(() => {
      activeScrollDriver = null;
    }, 65);
  };

  els.sourcePane.addEventListener('scroll', () => syncFromTo(els.sourcePane, els.targetPane, 'source'), { passive: true });
  els.targetPane.addEventListener('scroll', () => syncFromTo(els.targetPane, els.sourcePane, 'target'), { passive: true });
}

/* ==========================================================================
   DRAGGABLE SPLIT RESIZER
   ========================================================================== */
function setupSplitResizer() {
  let isDragging = false;

  els.splitResizer.addEventListener('mousedown', () => {
    isDragging = true;
    els.splitResizer.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    const rect = els.workspace.getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const pct = Math.min(72, Math.max(28, (offsetX / rect.width) * 100));
    els.sourcePaneWrapper.style.flex = `0 0 ${pct}%`;
    els.targetPaneWrapper.style.flex = `1 1 ${100 - pct}%`;
  });

  window.addEventListener('mouseup', () => {
    if (!isDragging) return;
    isDragging = false;
    els.splitResizer.classList.remove('dragging');
    document.body.style.cursor = '';
    recomputePdfOverlaySizes();
  });
  window.addEventListener('resize', () => recomputePdfOverlaySizes());
}

/* ==========================================================================
   GLOSSARY MANAGER & CONTEXTUAL TERM LOOKUP POPOVER
   ========================================================================== */
function renderGlossary() {
  const count = state.glossary.length;
  els.sidebarGlossaryCount.textContent = String(count);
  els.toolbarGlossaryCount.textContent = String(count);

  const q = state.glossaryFilter.trim().toLowerCase();
  const list = state.glossary.filter(
    (g) =>
      !q ||
      g.source.toLowerCase().includes(q) ||
      (g.target || '').toLowerCase().includes(q)
  );

  els.glossaryList.innerHTML = '';
  if (list.length === 0) {
    els.glossaryList.innerHTML = `<li style="text-align:center;color:var(--text-muted);font-size:12.5px;padding:16px;">Chưa có thuật ngữ phù hợp</li>`;
    return;
  }

  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'glossary-item';
    li.innerHTML = `
      <div>
        <div>
          <span class="glossary-term-main">${escapeHtml(item.source)}</span>
          <span class="glossary-arrow">→</span>
          <span class="glossary-target">${escapeHtml(item.mode === 'keep' ? `${item.source} (Giữ nguyên)` : item.target)}</span>
        </div>
        <div class="glossary-item-meta">
          <span class="type-tag">${item.mode === 'keep' ? 'Giữ tiếng Anh' : 'Dịch cố định'}</span>
          <span>${escapeHtml(item.domain || 'general')}</span>
        </div>
      </div>
      <button class="icon-btn-xs" data-del-gloss="${item.id}" title="Xóa thuật ngữ">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      </button>
    `;
    li.querySelector('[data-del-gloss]').addEventListener('click', async () => {
      await api.deleteGlossaryTerm(item.id);
      state.glossary = state.glossary.filter((g) => g.id !== item.id);
      renderGlossary();
      renderWorkspacePanes();
      showToast(`Đã gỡ "${item.source}" khỏi Glossary`);
    });
    els.glossaryList.appendChild(li);
  }
}

function setupSelectionTermLookup() {
  const handleMouseUp = async (e) => {
    // Ignore selection inside editor textarea or popover
    if (e.target.closest('.block-inline-editor') || e.target.closest('#selectionPopover')) return;

    const sel = window.getSelection();
    const text = (sel ? sel.toString() : '').trim();
    if (!text || text.length < 2 || text.length > 65) {
      els.selectionPopover.classList.add('hidden');
      return;
    }

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    state.selectedPhrase = text;

    // Position popover cleanly within viewport
    const popWidth = 340;
    let left = rect.left + rect.width / 2 - popWidth / 2;
    left = Math.max(14, Math.min(window.innerWidth - popWidth - 14, left));
    let top = rect.top - 16;

    els.popoverDomain.textContent = 'Đang tra cứu thuật ngữ...';
    els.popoverTermTitle.textContent = text;
    els.popoverDefinition.textContent = 'Đang phân tích ngữ cảnh học thuật...';
    els.popoverUsage.textContent = '';

    els.selectionPopover.classList.remove('hidden');
    els.selectionPopover.style.left = `${left}px`;
    els.selectionPopover.style.top = `${Math.max(14, top - 165)}px`;

    try {
      const info = await api.explainTerm(text, state.activeDoc?.domain || els.domainSelect.value);
      els.popoverDomain.textContent = info.domain || 'Thuật ngữ học thuật';
      els.popoverTermTitle.textContent = info.term || text;
      els.popoverDefinition.textContent = info.definition || '';
      els.popoverUsage.textContent = info.usage || '';

      // Re-adjust vertical position based on actual popover height
      const popH = els.selectionPopover.offsetHeight;
      const finalTop = rect.top - popH - 12 > 14 ? rect.top - popH - 12 : rect.bottom + 12;
      els.selectionPopover.style.top = `${finalTop}px`;
    } catch {
      els.popoverDefinition.textContent = 'Không thể tra cứu thuật ngữ lúc này.';
    }
  };

  els.targetPane.addEventListener('mouseup', handleMouseUp);
  els.sourcePane.addEventListener('mouseup', handleMouseUp);

  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('#selectionPopover')) {
      els.selectionPopover.classList.add('hidden');
    }
  });

  els.closePopoverBtn.addEventListener('click', () => els.selectionPopover.classList.add('hidden'));

  els.popoverPinKeepBtn.addEventListener('click', async () => {
    if (!state.selectedPhrase) return;
    const entry = await api.addGlossaryTerm({
      source: state.selectedPhrase,
      mode: 'keep',
      target: state.selectedPhrase,
      domain: state.activeDoc?.domain || els.domainSelect.value
    });
    upsertLocalGlossary(entry);
    els.selectionPopover.classList.add('hidden');
    renderGlossary();
    renderWorkspacePanes();
    showToast(`Đã ghim "${entry.source}" (Giữ nguyên tiếng Anh)`);
  });

  els.popoverPinCustomBtn.addEventListener('click', () => {
    els.selectionPopover.classList.add('hidden');
    els.glossaryDrawer.classList.remove('hidden');
    els.summaryDrawer.classList.add('hidden');
    els.glossarySourceInput.value = state.selectedPhrase;
    els.glossaryModeSelect.value = 'fixed';
    els.glossaryTargetWrap.classList.remove('hidden');
    els.glossaryTargetInput.focus();
  });
}

function upsertLocalGlossary(entry) {
  const idx = state.glossary.findIndex((g) => g.id === entry.id);
  if (idx >= 0) state.glossary[idx] = entry;
  else state.glossary.unshift(entry);
}

/* ==========================================================================
   AI SUMMARY DRAWER
   ========================================================================== */
async function openAiSummary() {
  if (!state.activeDoc) return;
  els.glossaryDrawer.classList.add('hidden');
  els.summaryDrawer.classList.remove('hidden');
  els.summaryDrawerBody.innerHTML = `<p style="color:var(--text-muted)">Đang trích xuất Mục tiêu, Phương pháp, Kết quả & Hạn chế...</p>`;

  try {
    const { summary } = await api.summarizeDocument(state.activeDoc);
    state.activeDoc.summary = summary;
    const kws = (summary.keywords || [])
      .map((k) => `<span class="summary-keyword-tag">#${escapeHtml(k)}</span>`)
      .join('');

    els.summaryDrawerBody.innerHTML = `
      <div class="summary-card">
        <div class="summary-card-label">1. Mục tiêu nghiên cứu (Objective)</div>
        <p>${renderRichAcademicText(summary.objective)}</p>
      </div>
      <div class="summary-card">
        <div class="summary-card-label">2. Phương pháp thực hiện (Methodology)</div>
        <p>${renderRichAcademicText(summary.methodology)}</p>
      </div>
      <div class="summary-card">
        <div class="summary-card-label">3. Kết quả chính (Key Findings)</div>
        <p>${renderRichAcademicText(summary.findings)}</p>
      </div>
      <div class="summary-card">
        <div class="summary-card-label">4. Hạn chế & Hướng mở (Limitations)</div>
        <p>${renderRichAcademicText(summary.limitations)}</p>
      </div>
      <div class="summary-keywords">${kws}</div>
    `;
  } catch (err) {
    els.summaryDrawerBody.innerHTML = `<p style="color:var(--danger)">Lỗi tóm tắt: ${escapeHtml(err.message)}</p>`;
  }
}

/* ==========================================================================
   TRANSLATION, UPLOAD, URL IMPORT & PERSISTENCE
   ========================================================================== */
async function persistActiveDocument() {
  if (!state.activeDoc) return;
  setSaveStatus('saving');
  try {
    const saved = await api.saveDocument(state.activeDoc);
    state.activeDoc = saved;
    const idx = state.documents.findIndex((d) => d.id === saved.id);
    if (idx >= 0) state.documents[idx] = saved;
    else state.documents.unshift(saved);
    renderFolders();
    renderHistory();
    setSaveStatus('saved');
  } catch {
    setSaveStatus('saved');
  }
}

/**
 * Translates large papers in safe chunks of 24 blocks so Render never hits HTTP timeouts
 * and automatically retries any untranslated blocks in a second pass for 100% completion.
 */
async function translateBlocksProgressively(blocks, options, onProgress = null) {
  const CHUNK_SIZE = 24;
  const total = blocks.length;
  if (total <= CHUNK_SIZE) {
    const res = await api.translateBlocks({ blocks, ...options });
    return res.blocks || blocks;
  }

  const out = [];
  const totalChunks = Math.ceil(total / CHUNK_SIZE);

  for (let c = 0; c < totalChunks; c++) {
    const slice = blocks.slice(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
    if (onProgress) {
      onProgress(c + 1, totalChunks, Math.min((c + 1) * CHUNK_SIZE, total), total);
    }
    try {
      const res = await api.translateBlocks({ blocks: slice, ...options });
      out.push(...(res.blocks || slice));
    } catch {
      // Retry slice once after short pause
      await new Promise((r) => setTimeout(r, 800));
      try {
        const retryRes = await api.translateBlocks({ blocks: slice, ...options });
        out.push(...(retryRes.blocks || slice));
      } catch {
        out.push(...slice);
      }
    }
  }

  // Targeted second pass for any long prose blocks that remained untranslated (e.g. due to transient 429)
  const isPureId = (s) => /^(ISSN:|DOI:|Journal Homepage:|https?:\/\/|www\.|E-?mail:)/i.test(String(s || '').trim());
  const missedIndices = [];
  out.forEach((b, idx) => {
    if (
      b.type !== 'math' &&
      !(b.type === 'meta' && isPureId(b.source)) &&
      typeof b.source === 'string' &&
      b.source.trim().length > 18 &&
      (!b.translated || b.translated.trim() === b.source.trim())
    ) {
      missedIndices.push(idx);
    }
  });

  if (missedIndices.length > 0 && options.sourceLang !== options.targetLang) {
    if (onProgress) {
      onProgress(totalChunks, totalChunks, total, total, `Đang dịch bổ sung ${missedIndices.length} đoạn còn sót...`);
    }
    const missedBlocks = missedIndices.map((idx) => out[idx]);
    for (let i = 0; i < missedBlocks.length; i += 16) {
      const sub = missedBlocks.slice(i, i + 16);
      try {
        const res = await api.translateBlocks({ blocks: sub, ...options, forceRetranslateFromSource: true });
        (res.blocks || []).forEach((tb, j) => {
          out[missedIndices[i + j]] = tb;
        });
      } catch {
        // keep best available
      }
    }
  }

  return out;
}

async function translateActiveDocument(forceRetranslateFromSource = true) {
  if (!state.activeDoc) return;

  // If in paste mode, first parse textarea content
  if (state.inputMode === 'paste') {
    await handleParseAndTranslatePaste();
    return;
  }

  state.activeDoc.sourceLang = els.sourceLangSelect.value;
  state.activeDoc.targetLang = els.targetLangSelect.value;
  state.activeDoc.domain = els.domainSelect.value;
  state.activeDoc.tone = els.toneSelect.value;

  const isHeavy = (state.activeDoc.sourceMeta?.pages || 1) >= 4 || (state.activeDoc.blocks?.length || 0) > 24;
  const run = async () => {
    const translatedBlocks = await translateBlocksProgressively(
      state.activeDoc.blocks,
      {
        sourceLang: state.activeDoc.sourceLang,
        targetLang: state.activeDoc.targetLang,
        domain: state.activeDoc.domain,
        tone: state.activeDoc.tone,
        glossary: state.glossary,
        forceRetranslateFromSource
      },
      (chunkIdx, totalChunks, doneBlocks, totalBlocks, customMsg) => {
        const pct = Math.min(96, Math.round(20 + (chunkIdx / totalChunks) * 75));
        els.loaderProgressBar.style.width = `${pct}%`;
        els.loaderSubtitle.textContent =
          customMsg || `Đang dịch từng phần ${chunkIdx}/${totalChunks} (${doneBlocks}/${totalBlocks} khối văn bản)...`;
      }
    );
    state.activeDoc.blocks = translatedBlocks;
    state.aiBlockOriginals.clear();
    await persistActiveDocument();
    renderWorkspacePanes();
    return translatedBlocks;
  };

  try {
    els.translateBtn.disabled = true;
    if (isHeavy) {
      await runHeavyLoader(
        'Đang biên dịch toàn bộ tài liệu học thuật...',
        `Áp dụng chuyên ngành & ${state.glossary.length} quy tắc Glossary`,
        run
      );
    } else {
      await run();
    }
    showToast('Đã hoàn tất dịch toàn bộ tài liệu & bảo toàn định dạng');
  } catch (err) {
    showToast(`Lỗi dịch: ${err.message}`);
  } finally {
    els.translateBtn.disabled = false;
  }
}

async function handleFileUpload(file) {
  if (!file) return;
  els.uploadModal.classList.add('hidden');
  setInputMode('document');

  const isTextLike = /\.(txt|md|tex)$/i.test(file.name);
  const isPdf = /\.pdf$/i.test(file.name);
  const isDocx = /\.docx$/i.test(file.name);

  try {
    let extractedVisualPages = null;

    const parsedDoc = await runHeavyLoader(
      `Đang phân tích file "${file.name}"...`,
      'Giữ nguyên 100% bố cục, màu sắc, ảnh, bảng biểu & định dạng PDF gốc',
      async () => {
        if (isPdf) {
          try {
            const pdfData = await extractPdfWithVisualLayout(file, (p, total) => {
              els.loaderSubtitle.textContent = `Đang render nguyên bản & đo tọa độ văn bản trang ${p}/${total}...`;
            });
            extractedVisualPages = pdfData.visualPages;

            els.loaderSubtitle.textContent = `Đang biên dịch toàn bộ ${pdfData.blocks.length} vùng văn bản giữ nguyên Style PDF gốc...`;
            const translatedBlocks = await translateBlocksProgressively(
              pdfData.blocks,
              {
                sourceLang: els.sourceLangSelect.value,
                targetLang: els.targetLangSelect.value,
                domain: els.domainSelect.value,
                tone: els.toneSelect.value,
                glossary: state.glossary,
                forceRetranslateFromSource: true
              },
              (chunkIdx, totalChunks, doneBlocks, totalBlocks, customMsg) => {
                const pct = Math.min(96, Math.round(35 + (chunkIdx / totalChunks) * 60));
                els.loaderProgressBar.style.width = `${pct}%`;
                els.loaderSubtitle.textContent =
                  customMsg || `Đang dịch phần ${chunkIdx}/${totalChunks} (${doneBlocks}/${totalBlocks} khối trên ${pdfData.visualPages.length} trang)...`;
              }
            );

            return {
              title: pdfData.title,
              folderId: state.activeFolderId !== 'all' ? state.activeFolderId : els.domainSelect.value,
              sourceType: pdfData.sourceType,
              sourceMeta: pdfData.sourceMeta,
              sourceLang: els.sourceLangSelect.value,
              targetLang: els.targetLangSelect.value,
              domain: els.domainSelect.value,
              tone: els.toneSelect.value,
              blocks: translatedBlocks
            };
          } catch (pdfErr) {
            console.warn('Visual PDF fallback:', pdfErr);
          }
        }

        let payload = { fileName: file.name, mimeType: file.type };
        if (isTextLike) {
          payload.plainText = await file.text();
        } else if (isDocx) {
          try {
            const extracted = await extractDocxFile(file);
            payload.plainText = extracted.plainText;
            payload.pages = extracted.pages;
            payload.layout = extracted.layout;
          } catch {
            payload.plainText = '';
          }
        } else {
          const dataUrl = await new Promise((resolve, reject) => {
            const r = new FileReader();
            r.onload = () => resolve(r.result);
            r.onerror = reject;
            r.readAsDataURL(file);
          });
          payload.contentBase64 = String(dataUrl).split(',')[1] || '';
        }

        const parsed = await api.uploadFile(payload);
        const translated = await api.translateBlocks({
          blocks: parsed.blocks,
          sourceLang: els.sourceLangSelect.value,
          targetLang: els.targetLangSelect.value,
          domain: els.domainSelect.value,
          tone: els.toneSelect.value,
          glossary: state.glossary,
          forceRetranslateFromSource: true
        });

        return {
          title: parsed.title,
          folderId: state.activeFolderId !== 'all' ? state.activeFolderId : els.domainSelect.value,
          sourceType: parsed.sourceType,
          sourceMeta: parsed.sourceMeta,
          sourceLang: els.sourceLangSelect.value,
          targetLang: els.targetLangSelect.value,
          domain: els.domainSelect.value,
          tone: els.toneSelect.value,
          blocks: translated.blocks
        };
      }
    );

    state.activeDoc = parsedDoc;
    await persistActiveDocument();
    if (extractedVisualPages && state.activeDoc?.id) {
      state.pdfVisualCache.set(state.activeDoc.id, extractedVisualPages);
      state.pdfViewMode = 'visual';
    }
    renderWorkspacePanes();
    showToast(
      extractedVisualPages
        ? `Đã giữ nguyên style & dịch "${file.name}" (${extractedVisualPages.length} trang PDF)`
        : `Đã nhập và dịch "${file.name}" thành công`
    );
  } catch (err) {
    showToast(`Không thể xử lý file: ${err.message}`);
  }
}

async function handleUrlImport(url) {
  if (!url.trim()) return;
  els.uploadModal.classList.add('hidden');
  setInputMode('document');

  try {
    const newDoc = await runHeavyLoader(
      'Đang trích xuất bài báo từ arXiv / DOI...',
      `Nguồn: ${url.trim()}`,
      async () => {
        const parsed = await api.parsePaperUrl(url.trim());
        const translated = await api.translateBlocks({
          blocks: parsed.blocks,
          sourceLang: els.sourceLangSelect.value,
          targetLang: els.targetLangSelect.value,
          domain: els.domainSelect.value,
          tone: els.toneSelect.value,
          glossary: state.glossary,
          forceRetranslateFromSource: true
        });

        return {
          title: parsed.title,
          folderId: state.activeFolderId !== 'all' ? state.activeFolderId : els.domainSelect.value,
          sourceType: parsed.sourceType,
          sourceMeta: parsed.sourceMeta,
          sourceLang: els.sourceLangSelect.value,
          targetLang: els.targetLangSelect.value,
          domain: els.domainSelect.value,
          tone: els.toneSelect.value,
          blocks: translated.blocks
        };
      }
    );

    state.activeDoc = newDoc;
    await persistActiveDocument();
    renderWorkspacePanes();
    showToast('Đã tải & dịch bài báo từ liên kết học thuật');
  } catch (err) {
    showToast(`Lỗi tải liên kết: ${err.message}`);
  }
}

async function handleParseAndTranslatePaste() {
  const raw = els.pasteTextarea.value.trim();
  if (!raw) {
    showToast('Vui lòng dán văn bản học thuật cần dịch');
    return;
  }

  try {
    els.parseAndTranslatePasteBtn.disabled = true;
    const { blocks } = await api.parseText(raw);
    const { blocks: translatedBlocks } = await api.translateBlocks({
      blocks,
      sourceLang: els.sourceLangSelect.value,
      targetLang: els.targetLangSelect.value,
      domain: els.domainSelect.value,
      tone: els.toneSelect.value,
      glossary: state.glossary,
      forceRetranslateFromSource: true
    });

    const firstHeading = blocks.find((b) => b.type === 'title' || b.type === 'heading')?.source;
    state.activeDoc = {
      id: state.activeDoc?.sourceType === 'text' ? state.activeDoc.id : undefined,
      title: firstHeading || `Bản dịch dán trực tiếp (${new Date().toLocaleTimeString('vi-VN')})`,
      folderId: state.activeFolderId !== 'all' ? state.activeFolderId : els.domainSelect.value,
      sourceType: 'text',
      sourceMeta: { fileName: 'Paste Text', pages: 1, layout: 'single-column', citationId: 'Direct Paste' },
      sourceLang: els.sourceLangSelect.value,
      targetLang: els.targetLangSelect.value,
      domain: els.domainSelect.value,
      tone: els.toneSelect.value,
      blocks: translatedBlocks
    };

    await persistActiveDocument();
    setInputMode('document');
    renderWorkspacePanes();
    showToast('Đã phân tích LaTeX/Bảng và hoàn tất bản dịch');
  } catch (err) {
    showToast(`Lỗi dịch văn bản: ${err.message}`);
  } finally {
    els.parseAndTranslatePasteBtn.disabled = false;
  }
}

/* ==========================================================================
   EXPORT ENGINE (PDF Layout-Preserved, DOCX, Markdown, Bilingual)
   ========================================================================== */
function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportLayoutPreservedPdf(doc, twoColumn = false) {
  const htmlBlocks = (doc.blocks || [])
    .map((b) => {
      const val = b.translated || b.source;
      if (b.type === 'title') return `<h1 class="span-all">${escapeHtml(val)}</h1>`;
      if (b.type === 'meta') return `<p class="meta span-all">${escapeHtml(val)}</p>`;
      if (b.type === 'heading') return `<h2>${escapeHtml(val)}</h2>`;
      if (b.type === 'math') return `<div class="math-box">${renderLatex(val, true)}</div>`;
      if (b.type === 'table') return `<div class="${twoColumn ? 'span-all' : ''}">${renderTableHtml(val, false)}</div>`;
      if (b.type === 'footnote') return `<div class="footnote span-all">${renderRichAcademicText(val)}</div>`;
      return `<p>${renderRichAcademicText(val)}</p>`;
    })
    .join('\n');

  const win = window.open('', '_blank', 'width=960,height=800');
  if (!win) {
    showToast('Trình duyệt đang chặn cửa sổ in PDF — vui lòng cho phép popup');
    return;
  }

  win.document.write(`<!DOCTYPE html>
  <html lang="vi">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(doc.title)} — PPP Translate ${twoColumn ? '2-Column Paper' : 'PDF'}</title>
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css" />
    <style>
      @page { margin: ${twoColumn ? '1.6cm' : '2.2cm'}; size: A4; }
      body { font-family: Georgia, "Times New Roman", serif; color: #161B26; line-height: ${twoColumn ? '1.48' : '1.65'}; font-size: ${twoColumn ? '9.8pt' : '11.5pt'}; max-width: ${twoColumn ? '860px' : '740px'}; margin: 0 auto; padding: 20px; }
      .paper-body { ${twoColumn ? 'column-count: 2; column-gap: 22px;' : ''} }
      .span-all { column-span: all; }
      h1 { font-size: ${twoColumn ? '16pt' : '19pt'}; color: #1E3A8A; margin: 0 0 6px; line-height: 1.25; text-align: ${twoColumn ? 'center' : 'left'}; }
      h2 { font-size: ${twoColumn ? '11pt' : '13.5pt'}; color: #1E3A8A; margin: 14px 0 6px; border-bottom: 1px solid #E2E8F0; padding-bottom: 3px; break-after: avoid; }
      p { text-align: justify; margin: 0 0 9px; }
      .meta { font-family: system-ui, sans-serif; font-size: 9pt; color: #525C70; margin-bottom: 16px; text-align: ${twoColumn ? 'center' : 'left'}; }
      .math-box { background: #F8FAFC; border-left: 2.5px solid #2E51A2; padding: 9px 12px; margin: 10px 0; text-align: center; break-inside: avoid; }
      .academic-table { width: 100%; border-collapse: collapse; margin: 12px 0; font-family: system-ui, sans-serif; font-size: 9pt; break-inside: avoid; }
      .academic-table th, .academic-table td { border: 1px solid #CBD5E1; padding: 5px 7px; }
      .academic-table th { background: #EEF2FF; color: #1E3A8A; text-align: left; }
      .cite-pill { color: #2E51A2; font-weight: 600; font-size: 0.9em; }
      .footnote { font-size: 8.5pt; color: #475569; border-top: 1px dashed #CBD5E1; padding-top: 8px; margin-top: 16px; }
      .math-frac { display: inline-flex; flex-direction: column; align-items: center; vertical-align: middle; margin: 0 3px; }
      .math-frac .num { border-bottom: 1px solid #111; padding: 0 3px; }
    </style>
  </head>
  <body>
    <div class="paper-body">${htmlBlocks}</div>
    <script>window.onload = () => setTimeout(() => window.print(), 350);</script>
  </body>
  </html>`);
  win.document.close();
}

function exportVisualPdfOriginalStyle(doc, visualPages) {
  const win = window.open('', '_blank', 'width=980,height=840');
  if (!win) {
    showToast('Trình duyệt đang chặn cửa sổ in PDF — vui lòng cho phép popup');
    return;
  }

  const blocksByPage = new Map();
  for (const b of doc.blocks || []) {
    const p = b.pdfLayout?.page;
    if (!p) continue;
    if (!blocksByPage.has(p)) blocksByPage.set(p, []);
    blocksByPage.get(p).push(b);
  }

  const sheetsHtml = visualPages
    .map((page) => {
      const overlays = (blocksByPage.get(page.pageNum) || [])
        .map((b) => {
          const l = b.pdfLayout;
          const fontFam =
            l.cssFontFamily ||
            (l.isMono
              ? '"JetBrains Mono", monospace'
              : l.isSerif
                ? '"Source Serif 4", Georgia, "Times New Roman", serif'
                : 'Calibri, "Segoe UI", Inter, Arial, sans-serif');
          const text = escapeHtml(b.translated || b.source);
          return `<div class="ov" data-bf="${l.fontSizePxAtBase}" data-bw="${l.basePageW}" style="left:${l.xPct}%;top:${l.yPct}%;width:${l.wPct}%;height:${l.hPct}%;background:${l.bgColor};color:${l.textColor};font-weight:${l.isBold ? 700 : 400};font-style:${l.isItalic ? 'italic' : 'normal'};text-align:${l.align};font-family:${fontFam};">${text}</div>`;
        })
        .join('');
      return `<div class="sheet"><img src="${page.imageUrl}" />${overlays}</div>`;
    })
    .join('\n');

  win.document.write(`<!DOCTYPE html>
  <html lang="vi">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(doc.title)} — Bản dịch giữ nguyên Style PDF</title>
    <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=Source+Serif+4:ital,wght@0,400;0,700;1,400&display=swap" rel="stylesheet" />
    <style>
      @page { margin: 0; size: A4; }
      * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { margin: 0; padding: 0; background: #e5e7eb; }
      .sheet { position: relative; width: 210mm; margin: 0 auto 8px; background: #fff; page-break-after: always; overflow: hidden; }
      .sheet img { display: block; width: 100%; height: auto; }
      .ov { position: absolute; overflow: hidden; line-height: 1.22; word-break: normal; overflow-wrap: break-word; hyphens: none; padding: 0 1px; }
      @media print { body { background: #fff; } .sheet { margin: 0; } }
    </style>
  </head>
  <body>
    ${sheetsHtml}
    <script>
      window.onload = () => {
        document.querySelectorAll('.sheet').forEach((sheet) => {
          const w = sheet.clientWidth;
          sheet.querySelectorAll('.ov').forEach((el) => {
            const baseF = parseFloat(el.dataset.bf || '14');
            const baseW = parseFloat(el.dataset.bw || '1000');
            let sz = Math.max(7.5, baseF * (w / baseW) * 0.96);
            const minSz = Math.max(7.5, sz * 0.84);
            el.style.fontSize = sz.toFixed(2) + 'px';
            el.style.lineHeight = '1.22';
            if (el.scrollHeight > el.clientHeight + 2) {
              for (const lh of ['1.17', '1.13', '1.09']) {
                el.style.lineHeight = lh;
                if (el.scrollHeight <= el.clientHeight + 2) break;
              }
            }
            let g = 0;
            while (el.scrollHeight > el.clientHeight + 2 && sz > minSz && g < 12) {
              sz -= 0.35;
              el.style.fontSize = sz.toFixed(2) + 'px';
              g++;
            }
          });
        });
        setTimeout(() => window.print(), 350);
      };
    </script>
  </body>
  </html>`);
  win.document.close();
}

async function handleExport(format) {
  if (!state.activeDoc) return;
  els.exportDropdown.classList.remove('open');

  if (format === 'pdf' || format === 'pdf-2col') {
    const visualPages = state.pdfVisualCache.get(state.activeDoc.id);
    if (visualPages && visualPages.length > 0 && format === 'pdf') {
      exportVisualPdfOriginalStyle(state.activeDoc, visualPages);
      return;
    }
    exportLayoutPreservedPdf(state.activeDoc, format === 'pdf-2col');
    return;
  }

  try {
    const file = await api.exportDocument(state.activeDoc, format);
    triggerDownload(file.filename, file.content, file.mime);
    showToast(`Đã xuất file ${file.filename}`);
  } catch (err) {
    showToast(`Lỗi xuất file: ${err.message}`);
  }
}

/* ==========================================================================
   MODE & NAVIGATION HELPERS
   ========================================================================== */
function setInputMode(mode) {
  state.inputMode = mode;
  els.modeDocumentBtn.classList.toggle('active', mode === 'document');
  els.modePasteBtn.classList.toggle('active', mode === 'paste');
  els.sourcePane.classList.toggle('hidden', mode === 'paste');
  els.pasteEditorPane.classList.toggle('hidden', mode !== 'paste');
  if (mode === 'paste') {
    els.pasteTextarea.focus();
  }
}

function selectDocument(doc) {
  state.activeDoc = doc;
  state.editingBlockId = null;
  state.aiBlockOriginals.clear();
  setInputMode('document');
  renderHistory();
  renderWorkspacePanes();
}

function renderAll() {
  renderFolders();
  renderHistory();
  renderGlossary();
  renderWorkspacePanes();
}

/* ==========================================================================
   EVENT BINDING & BOOTSTRAP
   ========================================================================== */
function bindEvents() {
  // Sidebar toggle (desktop collapse + mobile drawer)
  els.toggleSidebarBtn.addEventListener('click', () => {
    if (window.innerWidth <= 960) {
      els.appShell.classList.toggle('sidebar-mobile-open');
    } else {
      els.appShell.classList.toggle('sidebar-collapsed');
    }
  });
  els.closeSidebarBtn.addEventListener('click', () => els.appShell.classList.remove('sidebar-mobile-open'));
  els.sidebarBackdrop.addEventListener('click', () => els.appShell.classList.remove('sidebar-mobile-open'));

  // Search history
  els.historySearchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderHistory();
  });

  // New folder
  els.addFolderBtn.addEventListener('click', async () => {
    const name = window.prompt('Nhập tên thư mục nghiên cứu mới (VD: NLP 2026, Luận văn Thạc sĩ):');
    if (!name || !name.trim()) return;
    try {
      const folder = await api.createFolder(name.trim());
      state.folders.push(folder);
      renderFolders();
      showToast(`Đã tạo thư mục "${folder.name}"`);
    } catch (err) {
      showToast(err.message);
    }
  });

  // New Document button -> opens Upload/Link modal or switches cleanly
  els.newDocBtn.addEventListener('click', () => {
    els.uploadModal.classList.remove('hidden');
  });

  // Input mode switcher
  els.modeDocumentBtn.addEventListener('click', () => setInputMode('document'));
  els.modePasteBtn.addEventListener('click', () => setInputMode('paste'));

  // Paste editor live word/char counter
  const updatePasteStats = () => {
    const { words, chars } = countWordsAndChars(els.pasteTextarea.value);
    const label = `${words.toLocaleString('vi-VN')} từ · ${chars.toLocaleString('vi-VN')} ký tự`;
    els.pasteWordCount.textContent = label;
    els.sourceStats.textContent = label;
  };
  els.pasteTextarea.addEventListener('input', updatePasteStats);
  els.clearPasteBtn.addEventListener('click', () => {
    els.pasteTextarea.value = '';
    updatePasteStats();
  });
  els.parseAndTranslatePasteBtn.addEventListener('click', handleParseAndTranslatePaste);

  // Document title edit & auto-save
  let titleTimer = null;
  els.docTitleInput.addEventListener('input', () => {
    if (!state.activeDoc) return;
    state.activeDoc.title = els.docTitleInput.value;
    clearTimeout(titleTimer);
    titleTimer = setTimeout(() => persistActiveDocument(), 550);
  });

  // Theme toggle (Light / Dark)
  const savedTheme = localStorage.getItem('ppp-theme') || 'light';
  document.documentElement.setAttribute('data-theme', savedTheme);
  els.toggleThemeBtn.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('ppp-theme', next);
    showToast(next === 'dark' ? 'Đã bật Chế độ Tối (Dark Mode)' : 'Đã bật Chế độ Sáng (Light Mode)');
  });

  // Reading typography toggles (Serif / Sans + Size)
  els.toggleFontBtn.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-font') === 'serif' ? 'sans' : 'serif';
    document.documentElement.setAttribute('data-font', next);
    showToast(next === 'serif' ? 'Phông chữ đọc học thuật: Serif' : 'Phông chữ hiện đại: Sans-serif');
  });

  els.fontMinusBtn.addEventListener('click', () => {
    if (state.pdfVisualCache.has(state.activeDoc?.id) && state.pdfViewMode === 'visual') {
      state.pdfZoom = Math.max(0.7, +(state.pdfZoom - 0.1).toFixed(2));
      renderWorkspacePanes();
      return;
    }
    state.readingSize = Math.max(13, state.readingSize - 1);
    document.documentElement.style.setProperty('--reading-size', `${state.readingSize}px`);
  });
  els.fontPlusBtn.addEventListener('click', () => {
    if (state.pdfVisualCache.has(state.activeDoc?.id) && state.pdfViewMode === 'visual') {
      state.pdfZoom = Math.min(1.4, +(state.pdfZoom + 0.1).toFixed(2));
      renderWorkspacePanes();
      return;
    }
    state.readingSize = Math.min(21, state.readingSize + 1);
    document.documentElement.style.setProperty('--reading-size', `${state.readingSize}px`);
  });

  // PDF Visual vs Structured Text mode toggle
  els.pdfVisualModeBtn.addEventListener('click', () => {
    state.pdfViewMode = 'visual';
    renderWorkspacePanes();
  });
  els.pdfTextModeBtn.addEventListener('click', () => {
    state.pdfViewMode = 'text';
    renderWorkspacePanes();
  });

  // Academic translation controls
  els.swapLangBtn.addEventListener('click', () => {
    const src = els.sourceLangSelect.value;
    const trg = els.targetLangSelect.value;
    if (src === 'auto') {
      els.sourceLangSelect.value = trg;
      els.targetLangSelect.value = trg === 'en' ? 'vi' : 'en';
    } else {
      els.sourceLangSelect.value = trg;
      els.targetLangSelect.value = src;
    }
    translateActiveDocument(true);
  });

  els.translateBtn.addEventListener('click', () => translateActiveDocument(true));
  els.toneSelect.addEventListener('change', () => translateActiveDocument(false));
  els.domainSelect.addEventListener('change', () => translateActiveDocument(false));
  els.targetLangSelect.addEventListener('change', () => translateActiveDocument(true));

  els.syncScrollCheckbox.addEventListener('change', (e) => {
    state.syncScroll = e.target.checked;
    showToast(state.syncScroll ? 'Đã bật Cuộn đồng bộ (Sync Scroll)' : 'Đã tắt Cuộn đồng bộ');
  });

  // Copy full translation as Markdown
  els.copyTranslationBtn.addEventListener('click', async () => {
    if (!state.activeDoc) return;
    try {
      const { content } = await api.exportDocument(state.activeDoc, 'markdown');
      await navigator.clipboard.writeText(content);
      showToast('Đã sao chép toàn bộ bản dịch (giữ nguyên LaTeX)');
    } catch {
      showToast('Không thể truy cập clipboard');
    }
  });

  // Export dropdown
  els.exportMenuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    els.exportDropdown.classList.toggle('open');
  });
  document.addEventListener('click', () => els.exportDropdown.classList.remove('open'));
  els.exportMenu.querySelectorAll('[data-export]').forEach((btn) => {
    btn.addEventListener('click', () => handleExport(btn.dataset.export));
  });

  // Upload modal & Drag-and-drop
  els.openUploadBtn.addEventListener('click', () => els.uploadModal.classList.remove('hidden'));
  els.closeUploadModalBtn.addEventListener('click', () => els.uploadModal.classList.add('hidden'));
  els.uploadModal.addEventListener('click', (e) => {
    if (e.target === els.uploadModal) els.uploadModal.classList.add('hidden');
  });

  els.modalDropzone.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleFileUpload(e.target.files[0]);
    e.target.value = '';
  });

  els.modalDropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.modalDropzone.classList.add('drag-over');
  });
  els.modalDropzone.addEventListener('dragleave', () => els.modalDropzone.classList.remove('drag-over'));
  els.modalDropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.modalDropzone.classList.remove('drag-over');
    if (e.dataTransfer.files?.[0]) handleFileUpload(e.dataTransfer.files[0]);
  });

  // Global window drag & drop directly onto workspace
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      dragDepth++;
      els.dragOverlay.classList.add('active');
    }
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dragOverlay.classList.remove('active');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dragOverlay.classList.remove('active');
    if (e.dataTransfer.files?.[0] && !e.target.closest('#modalDropzone')) {
      handleFileUpload(e.dataTransfer.files[0]);
    }
  });

  // URL import (arXiv / DOI)
  els.urlImportForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleUrlImport(els.paperUrlInput.value);
  });

  // AI Summary Drawer
  els.openSummaryBtn.addEventListener('click', openAiSummary);
  els.closeSummaryDrawerBtn.addEventListener('click', () => els.summaryDrawer.classList.add('hidden'));
  els.copySummaryBtn.addEventListener('click', async () => {
    const s = state.activeDoc?.summary;
    if (!s) return;
    const md = [
      `# Tóm tắt nhanh: ${state.activeDoc.title}`,
      `- **Mục tiêu:** ${s.objective}`,
      `- **Phương pháp:** ${s.methodology}`,
      `- **Kết quả chính:** ${s.findings}`,
      `- **Hạn chế:** ${s.limitations}`
    ].join('\n');
    await navigator.clipboard.writeText(md);
    showToast('Đã sao chép bản tóm tắt Markdown');
  });

  // Glossary Drawer
  const openGlossary = () => {
    els.summaryDrawer.classList.add('hidden');
    els.glossaryDrawer.classList.remove('hidden');
  };
  els.openGlossaryBtn.addEventListener('click', openGlossary);
  els.sidebarGlossaryBtn.addEventListener('click', openGlossary);
  els.closeGlossaryDrawerBtn.addEventListener('click', () => els.glossaryDrawer.classList.add('hidden'));

  els.glossaryModeSelect.addEventListener('change', () => {
    els.glossaryTargetWrap.classList.toggle('hidden', els.glossaryModeSelect.value === 'keep');
  });

  els.glossaryForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const source = els.glossarySourceInput.value.trim();
    const mode = els.glossaryModeSelect.value;
    const target = mode === 'keep' ? source : els.glossaryTargetInput.value.trim() || source;
    const domain = els.glossaryDomainSelect.value;
    if (!source) return;

    const entry = await api.addGlossaryTerm({ source, mode, target, domain });
    upsertLocalGlossary(entry);
    els.glossarySourceInput.value = '';
    els.glossaryTargetInput.value = '';
    renderGlossary();
    renderWorkspacePanes();
    showToast(`Đã ghim thuật ngữ "${entry.source}"`);
  });

  els.glossaryFilterInput.addEventListener('input', (e) => {
    state.glossaryFilter = e.target.value;
    renderGlossary();
  });

  els.applyGlossaryRetranslateBtn.addEventListener('click', async () => {
    els.glossaryDrawer.classList.add('hidden');
    await translateActiveDocument(false);
  });

  // Mobile/Tablet Pane Tabs
  els.mobilePaneTabs.querySelectorAll('.pane-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      els.mobilePaneTabs.querySelectorAll('.pane-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      const pane = tab.dataset.pane;
      els.workspace.classList.remove('mobile-show-source', 'mobile-show-target');
      if (pane === 'source') els.workspace.classList.add('mobile-show-source');
      if (pane === 'target') els.workspace.classList.add('mobile-show-target');
    });
  });
}

function updateApiKeyUi(serverLiveConfigured = false) {
  const active = hasConfiguredApiKey() || serverLiveConfigured;
  els.openApiSettingsBtn.classList.toggle('connected', active);
  els.apiBtnLabel.textContent = active ? 'Gemini: Đã kết nối' : 'Gemini API';
  if (els.engineStatusText) {
    els.engineStatusText.textContent = active
      ? `Gemini Live (${getSavedModel()})`
      : 'Gắn Gemini AI Key để dịch thật';
  }
}

function openApiSettingsModal() {
  els.geminiApiKeyInput.value = getSavedApiKey();
  els.geminiModelSelect.value = getSavedModel();
  els.apiTestStatus.classList.add('hidden');
  els.apiSettingsModal.classList.remove('hidden');
}

function bindApiSettingsEvents() {
  els.openApiSettingsBtn.addEventListener('click', openApiSettingsModal);
  els.engineStatusBadge.addEventListener('click', openApiSettingsModal);
  els.closeApiSettingsBtn.addEventListener('click', () => els.apiSettingsModal.classList.add('hidden'));
  els.apiSettingsModal.addEventListener('click', (e) => {
    if (e.target === els.apiSettingsModal) els.apiSettingsModal.classList.add('hidden');
  });

  els.testApiKeyBtn.addEventListener('click', async () => {
    const key = els.geminiApiKeyInput.value.trim();
    const model = els.geminiModelSelect.value;
    if (!key) {
      els.apiTestStatus.className = 'api-test-status err';
      els.apiTestStatus.textContent = 'Vui lòng dán khóa API trước khi kiểm tra.';
      return;
    }
    els.apiTestStatus.className = 'api-test-status';
    els.apiTestStatus.textContent = 'Đang kiểm tra kết nối tới Google Gemini...';
    els.testApiKeyBtn.disabled = true;
    try {
      await testGeminiConnection(key, model);
      els.apiTestStatus.className = 'api-test-status ok';
      els.apiTestStatus.textContent = `Kết nối thành công tới ${model}! Bạn có thể nhấn "Lưu & Kích hoạt Gemini".`;
    } catch (err) {
      els.apiTestStatus.className = 'api-test-status err';
      els.apiTestStatus.textContent = `Kết nối thất bại: ${err.message}`;
    } finally {
      els.testApiKeyBtn.disabled = false;
    }
  });

  els.clearApiKeyBtn.addEventListener('click', () => {
    saveApiKey('');
    els.geminiApiKeyInput.value = '';
    els.apiTestStatus.classList.add('hidden');
    updateApiKeyUi(false);
    showToast('Đã xóa Gemini API Key khỏi trình duyệt');
  });

  els.apiSettingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveApiKey(els.geminiApiKeyInput.value.trim());
    saveModel(els.geminiModelSelect.value);
    updateApiKeyUi(false);
    els.apiSettingsModal.classList.add('hidden');
    showToast(
      hasConfiguredApiKey()
        ? `Đã kích hoạt Gemini AI (${getSavedModel()})`
        : 'Đã chuyển về bộ máy dịch nội bộ'
    );
  });
}

function populate19Languages() {
  els.sourceLangSelect.innerHTML =
    `<option value="auto">Tự động nhận diện (19+ ngôn ngữ)</option>` +
    LANGUAGES_19.map((l) => `<option value="${l.code}">${escapeHtml(l.label)}</option>`).join('');
  els.targetLangSelect.innerHTML = LANGUAGES_19.map(
    (l) => `<option value="${l.code}">${escapeHtml(l.label)}</option>`
  ).join('');
}

function refreshQualityAuditBadge() {
  if (!state.activeDoc || !els.openAuditBtn) return;
  const audit = runQualityAudit(state.activeDoc, state.glossary);
  const errors = audit.issues.filter((i) => i.severity === 'error').length;
  const warns = audit.issues.filter((i) => i.severity === 'warn').length;

  els.openAuditBtn.classList.remove('has-warn', 'has-error');
  if (errors > 0) {
    els.openAuditBtn.classList.add('has-error');
    els.auditBadgeText.textContent = `Kiểm tra: ${errors} lỗi`;
  } else if (warns > 0) {
    els.openAuditBtn.classList.add('has-warn');
    els.auditBadgeText.textContent = `Kiểm tra: ${warns} lưu ý`;
  } else {
    els.auditBadgeText.textContent = `Chuẩn ${audit.score}%`;
  }
  return audit;
}

function renderAuditDrawer() {
  if (!state.activeDoc) return;
  const audit = refreshQualityAuditBadge();
  const scoreCls = audit.score >= 95 ? '' : audit.score >= 75 ? 'warn' : 'err';

  let html = `
    <div class="audit-score-banner">
      <div>
        <div style="font-size:12px;color:var(--text-secondary);font-weight:600;">Độ toàn vẹn học thuật (PPP Check)</div>
        <div style="font-size:12px;color:var(--text-muted);margin-top:3px;">Đạt ${audit.passedChecks}/${audit.totalChecks} tiêu chí LaTeX · Trích dẫn · Số liệu · Glossary · Bố cục</div>
      </div>
      <div class="audit-score-num ${scoreCls}">${audit.score}%</div>
    </div>
  `;

  if (audit.issues.length === 0) {
    html += `
      <div class="summary-card">
        <div class="summary-card-label">✓ Toàn bộ kiểm tra đều đạt</div>
        <p>Mọi công thức LaTeX, trích dẫn [n], số liệu định lượng, quy tắc Glossary và tỷ lệ độ dài bố cục đều khớp chuẩn giữa bản gốc và bản dịch.</p>
      </div>
    `;
  } else {
    html += audit.issues
      .map(
        (iss) => `
      <div class="audit-issue-card ${iss.severity}" data-jump-block="${iss.blockId}">
        <div class="audit-issue-top">
          <span>${iss.severity === 'error' ? '✕' : '⚠'} ${escapeHtml(iss.category)} · Đoạn #${iss.blockIndex}</span>
          <span style="color:var(--accent)">Nhảy tới đoạn →</span>
        </div>
        <p class="audit-issue-msg">${escapeHtml(iss.message)}</p>
      </div>`
      )
      .join('');
  }

  els.auditDrawerBody.innerHTML = html;
  els.auditDrawerBody.querySelectorAll('[data-jump-block]').forEach((card) => {
    card.addEventListener('click', () => {
      const id = card.dataset.jumpBlock;
      const trg = els.targetPane.querySelector(`[data-block-id="${id}"]`);
      const src = els.sourcePane.querySelector(`[data-block-id="${id}"]`);
      if (trg) {
        trg.scrollIntoView({ behavior: 'smooth', block: 'center' });
        trg.classList.remove('audit-flash');
        void trg.offsetWidth;
        trg.classList.add('audit-flash');
      }
      if (src) src.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });
}

function bindAuditEvents() {
  els.openAuditBtn.addEventListener('click', () => {
    els.summaryDrawer.classList.add('hidden');
    els.glossaryDrawer.classList.add('hidden');
    els.auditDrawer.classList.remove('hidden');
    renderAuditDrawer();
  });
  els.closeAuditDrawerBtn.addEventListener('click', () => els.auditDrawer.classList.add('hidden'));
  els.rerunAuditBtn.addEventListener('click', () => {
    renderAuditDrawer();
    showToast('Đã cập nhật kết quả kiểm tra PPP Check');
  });
}

function renderAuthUi() {
  if (state.user) {
    els.authSignedOutBox.classList.add('hidden');
    els.authSignedInBox.classList.remove('hidden');
    els.authUserName.textContent = state.user.name || 'Người dùng Google';
    els.authUserEmail.textContent = state.user.email || '';
    els.authUserAvatar.src = state.user.picture || '';
    els.authUserAvatar.style.display = state.user.picture ? 'block' : 'none';
  } else {
    els.authSignedInBox.classList.add('hidden');
    els.authSignedOutBox.classList.remove('hidden');
    initGoogleSignInButton();
  }
}

let gisInitialized = false;

function initGoogleSignInButton() {
  if (!state.googleClientId || !els.googleSignInSlot) return;

  const tryRender = () => {
    if (!window.google?.accounts?.id) return false;
    if (!gisInitialized) {
      window.google.accounts.id.initialize({
        client_id: state.googleClientId,
        callback: async (response) => {
          if (!response?.credential) return;
          try {
            const { user } = await api.loginWithGoogle(response.credential);
            state.user = user;
            await reloadWorkspaceState();
            showToast(`Xin chào ${user.name}! Đã đồng bộ dữ liệu theo tài khoản Google.`);
          } catch (err) {
            showToast(`Đăng nhập Google thất bại: ${err.message}`);
          }
        }
      });
      gisInitialized = true;
    }

    els.googleSignInSlot.innerHTML = '';
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    window.google.accounts.id.renderButton(els.googleSignInSlot, {
      type: 'standard',
      theme: isDark ? 'filled_black' : 'outline',
      size: 'medium',
      text: 'signin_with',
      shape: 'rectangular',
      width: 224,
      locale: 'vi'
    });
    return true;
  };

  if (!tryRender()) {
    let retries = 0;
    const timer = setInterval(() => {
      retries++;
      if (tryRender() || retries > 25) clearInterval(timer);
    }, 300);
  }
}

function bindAuthEvents() {
  els.logoutBtn?.addEventListener('click', async () => {
    try {
      await api.logout();
      if (window.google?.accounts?.id) {
        window.google.accounts.id.disableAutoSelect();
      }
      state.user = null;
      state.pdfVisualCache.clear();
      await reloadWorkspaceState();
      showToast('Đã đăng xuất tài khoản Google');
    } catch (err) {
      showToast(`Lỗi đăng xuất: ${err.message}`);
    }
  });
}

async function reloadWorkspaceState() {
  const data = await api.getState();
  state.user = data.user || null;
  state.storageEngine = data.storage?.engine || 'local-json';
  state.storageDb = data.storage?.database || 'local';
  state.googleClientId = data.googleClientId || state.googleClientId;
  state.folders = data.folders || [];
  state.documents = data.documents || [];
  state.glossary = data.glossary || [];
  state.activeFolderId = 'all';
  state.activeDoc = state.documents[0] || null;

  setSaveStatus('saved');
  updateApiKeyUi(Boolean(data.liveLlmConfigured));
  renderAuthUi();
  renderAll();
}

async function init() {
  populate19Languages();
  bindEvents();
  bindApiSettingsEvents();
  bindAuditEvents();
  bindAuthEvents();
  setupSyncScroll();
  setupSplitResizer();
  setupSelectionTermLookup();

  try {
    await reloadWorkspaceState();

    // Re-render math once KaTeX script finishes defer loading
    window.addEventListener('load', () => {
      if (window.katex) renderWorkspacePanes();
    });
  } catch (err) {
    showToast(`Lỗi khởi tạo dữ liệu: ${err.message}`);
  }
}

init();
