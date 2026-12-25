import { api, clearSavedSessionToken } from './api.js';
import { syncAdminButton } from './admin.js';
import { escapeHtml, renderLatex, renderRichAcademicText } from './math-renderer.js';
import { lookupTerm } from './wikimedia.mjs';
import { lookupWord } from './dictionary.mjs';
import { searchPapers } from './paper-search.mjs';
import { createLayoutProvider, getLayoutAiMode, setLayoutAiMode } from './layout-ai.js';
import { createTableProvider } from './table-ai.js';
import { prefetchLookups } from './lookup-prefetch.mjs';
import { detectLanguageFromBlocks } from './lang-detect.js';
import { extractDocxFile } from './doc-extractor.js';
import { parseLatexPaper } from './latex-source.mjs';
import { parseDocxForTranslation, buildTranslatedDocx } from './docx-inplace.js';
import { isLowMemoryDevice, inAppBrowserName } from './device-profile.mjs';
import { extractPdfWithVisualLayout, renderOriginalPdfVisualsFromBuffer, EXTRACT_VERSION } from './pdf-layout-engine.js';
import { LANGUAGES_19, runQualityAudit } from './rosettex-pipeline.js';
import { pickArticleTitle } from './article-title.mjs';
import { repairBlockCitations } from './cite-repair.js';
import { resolveBlockColIndex, floatSideForFigure } from './figure-float.js';
import { readScanPages, inOriginalOrder } from './scan-pages.mjs';
import { buildBlocksFromPageOcr } from './pdf-hard-shield.js';
import { buildDomainOptgroupsHtml, getDomainLabel } from './domains.js';
import { generateAcademicDocx } from './docx-exporter.js';
import { repairMath, translateMathWords } from './math-vision.js';
import { createFontPicker, fontStackFor } from './font-picker.js';
import {
  ocrRasterFigures,
  translateFigureTexts,
  translateTableCells,
  figureNeedsComposition,
  figureCacheKey,
  composeTranslatedFigure
} from './figure-translator.js';
import {
  expandCitationNumbers,
  buildReferenceIndex,
  extractDocumentCitationMeta,
  enrichCitationFromCrossref,
  formatAllCitations
} from './citation-engine.js';
import { computeWordDiff } from './diff-engine.js';
import { buildDocSearchIndex, searchDocIndex, retrieveRagPassages } from './paper-search-chat.js';
import { createDefensePanel } from './defense.mjs';
import {
  getOfflineTranslationModel,
  translateBlocksLocallyInBrowser,
  getBrowserSemanticReranker,
  PaperSpeechReader
} from './browser-ai.js';
import { generateTypstSource } from './typst-exporter.js';
import { createPdfExporter } from './pdf-export.js';
import { safeFileStem } from './text-export.mjs';
import { lookupTmBlocks, storeTmBlocks, exportGlossaryCsv, parseGlossaryImport } from './translation-memory.js';
import { deviceTranslatorSupported, deviceAvailability, primeDeviceTranslator, translateBlocksOnDevice } from './device-translator.js';
import { isClientSkippedBlock, isClientBlockUnderTranslated } from './untranslated.mjs';
import { translateStandardHeading } from './heading-terms.mjs';
import { createZipBlob } from './batch-zip.js';
import { attachWindowedPdfImageManager } from './pdf-lazy-canvas.js';

const SESSION_EXP_STORAGE_KEY = 'ppp_last_session_exp';
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const state = {
  user: null,
  sessionExpiresAt: null,
  sessionTimerId: null,
  sessionIntervalId: null,
  pendingAuthAction: null,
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
  customFont: (() => { try { return localStorage.getItem('ppp-font') || null; } catch { return null; } })(), // any font family picked in the Aa panel (all Word fonts / installed fonts)
  customFontCat: (() => { try { return localStorage.getItem('ppp-font-cat') || null; } catch { return null; } })(),
  pdfFontOverride: null, // null = match PDF's single native font ('sans' | 'serif')
  pdfViewMode: 'visual', // 'visual' (reflowable A4 paper mirror) | 'text' (structured paragraphs)
  srcLangTouched: false,
  tgtLangTouched: false,
  pdfVisualCache: new Map(), // docId -> [{ pageNum, width, height, aspectRatio, imageUrl, runningHeader, runningFooterPage, isTwoCol }]
  pdfAssetCache: new Map(), // docId -> Map(blockId -> { imageUrl, logoUrl }) — strictly scoped per document!
  pdfLoadingDocs: new Set(), // docIds currently restoring original PDF binary from IndexedDB/MongoDB
  pdfMissingDocs: new Set(), // older docIds saved before binary PDF storage was enabled
  docLoadingIds: new Set(), // docIds currently lazy-loading full blocks[] from /api/documents/:id
  editingBlockId: null,
  selectedPhrase: '',
  aiBlockOriginals: new Map(), // blockId -> original AI translation before manual edit
  viewMode: 'split', // 'split' | 'immersive' | 'focus'
  showDiff: false,
  docSearchCache: { key: '', index: null },
  chatHistoryByDoc: new Map(), // docId -> [{ role, text }]
  citationFormats: null,
  activeCiteFormat: 'apa',
  semanticReranker: null,
  speechReader: null,
  translateAbortController: null,
  searchScope: 'doc', // 'doc' | 'library'
  batchQueue: [],
  batchRunning: false
};

// DOM References
const $ = (id) => document.getElementById(id);

const els = {
  appShell: $('appShell'),
  sidebar: $('sidebar'),
  sidebarBackdrop: $('sidebarBackdrop'),
  toggleSidebarBtn: $('toggleSidebarBtn'),
  closeSidebarBtn: $('closeSidebarBtn'),
  brandHomeBtn: $('brandHomeBtn'),
  closeActiveDocBtn: $('closeActiveDocBtn'),
  newDocBtn: $('newDocBtn'),
  historySearchInput: $('historySearchInput'),
  addFolderBtn: $('addFolderBtn'),
  folderList: $('folderList'),
  historyList: $('historyList'),
  docCountPill: $('docCountPill'),
  authSignedOutBox: $('authSignedOutBox'),
  authSignedInBox: $('authSignedInBox'),
  googleSignInSlot: $('googleSignInSlot'),
  authUserAvatar: $('authUserAvatar'),
  authUserName: $('authUserName'),
  authUserEmail: $('authUserEmail'),
  authSessionTimer: $('authSessionTimer'),
  logoutBtn: $('logoutBtn'),
  authGateModal: $('authGateModal'),
  authGateTitle: $('authGateTitle'),
  authGateSubtitle: $('authGateSubtitle'),
  authGateMessage: $('authGateMessage'),
  authExpiredBanner: $('authExpiredBanner'),
  authGateGoogleSlot: $('authGateGoogleSlot'),
  closeAuthGateBtn: $('closeAuthGateBtn'),

  docTitleInput: $('docTitleInput'),
  docMetaChips: $('docMetaChips'),
  modeDocumentBtn: $('modeDocumentBtn'),
  modePasteBtn: $('modePasteBtn'),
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
  openAuditBtn: $('openAuditBtn'),
  auditBadgeText: $('auditBadgeText'),
  aiToolsDropdown: $('aiToolsDropdown'),
  aiToolsMenuBtn: $('aiToolsMenuBtn'),
  aiToolsActiveDot: $('aiToolsActiveDot'),
  openSummaryBtn: $('openSummaryBtn'),
  openDefenseBtn: $('openDefenseBtn'),
  defenseModal: $('defenseModal'),
  defenseBody: $('defenseBody'),
  defenseNewBtn: $('defenseNewBtn'),
  closeDefenseModalBtn: $('closeDefenseModalBtn'),
  openGlossaryBtn: $('openGlossaryBtn'),
  glossaryCountBadge: $('glossaryCountBadge'),
  openBatchModalBtn: $('openBatchModalBtn'),
  reflectionToggle: $('reflectionToggle'),
  openChatDrawerBtn: $('openChatDrawerBtn'),
  openCiteModalBtn: $('openCiteModalBtn'),
  speechReadBtn: $('speechReadBtn'),
  speechReadLabel: $('speechReadLabel'),
  offlineTranslateBtn: $('offlineTranslateBtn'),
  viewModeSwitch: $('viewModeSwitch'),
  toggleDiffBtn: $('toggleDiffBtn'),
  liveTranslateBar: $('liveTranslateBar'),
  liveTranslatePct: $('liveTranslatePct'),
  liveTranslateText: $('liveTranslateText'),
  liveTranslateFill: $('liveTranslateFill'),
  cancelTranslateBtn: $('cancelTranslateBtn'),
  loaderPercent: $('loaderPercent'),
  exportGlossaryCsvBtn: $('exportGlossaryCsvBtn'),
  importGlossaryBtn: $('importGlossaryBtn'),
  importGlossaryFileInput: $('importGlossaryFileInput'),
  searchScopeTabs: $('searchScopeTabs'),
  batchModal: $('batchModal'),
  closeBatchModalBtn: $('closeBatchModalBtn'),
  batchDropzone: $('batchDropzone'),
  batchFileInput: $('batchFileInput'),
  batchOverallWrap: $('batchOverallWrap'),
  batchOverallText: $('batchOverallText'),
  batchOverallPct: $('batchOverallPct'),
  batchOverallFill: $('batchOverallFill'),
  batchQueueList: $('batchQueueList'),
  clearBatchBtn: $('clearBatchBtn'),
  downloadBatchZipBtn: $('downloadBatchZipBtn'),
  startBatchBtn: $('startBatchBtn'),
  auditDrawer: $('auditDrawer'),
  closeAuditDrawerBtn: $('closeAuditDrawerBtn'),
  auditDrawerBody: $('auditDrawerBody'),
  runGrammarFixBtn: $('runGrammarFixBtn'),
  rerunAuditBtn: $('rerunAuditBtn'),
  chatPaperDrawer: $('chatPaperDrawer'),
  closeChatDrawerBtn: $('closeChatDrawerBtn'),
  docSearchInput: $('docSearchInput'),
  docSearchCount: $('docSearchCount'),
  docSearchResults: $('docSearchResults'),
  semanticRagToggle: $('semanticRagToggle'),
  semanticRagStatus: $('semanticRagStatus'),
  chatQuickPrompts: $('chatQuickPrompts'),
  chatMessages: $('chatMessages'),
  chatPaperForm: $('chatPaperForm'),
  chatQuestionInput: $('chatQuestionInput'),
  chatSendBtn: $('chatSendBtn'),
  citationModal: $('citationModal'),
  closeCitationModalBtn: $('closeCitationModalBtn'),
  citeEnrichStatus: $('citeEnrichStatus'),
  citeFormatTabs: $('citeFormatTabs'),
  citationOutput: $('citationOutput'),
  copyCitationBtn: $('copyCitationBtn'),
  downloadBibBtn: $('downloadBibBtn'),
  citationTooltip: $('citationTooltip'),
  citeTooltipTitle: $('citeTooltipTitle'),
  citeTooltipBody: $('citeTooltipBody'),
  closeCiteTooltipBtn: $('closeCiteTooltipBtn'),
  syncScrollCheckbox: $('syncScrollCheckbox'),
  translateBtn: $('translateBtn'),

  mobilePaneTabs: $('mobilePaneTabs'),
  workspace: $('workspace'),
  studioWelcome: $('studioWelcome'),
  hero3dFrame: $('hero3dFrame'),
  hero3dCard: $('hero3dCard'),
  heroUploadBtn: $('heroUploadBtn'),
  heroPasteBtn: $('heroPasteBtn'),
  tileUploadPdf: $('tileUploadPdf'),
  tileImportLink: $('tileImportLink'),
  tilePasteDirect: $('tilePasteDirect'),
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
  paperSearchForm: $('paperSearchForm'),
  paperSearchInput: $('paperSearchInput'),
  paperSearchBtn: $('paperSearchBtn'),
  paperSearchSort: $('paperSearchSort'),
  paperSearchOa: $('paperSearchOa'),
  paperResults: $('paperResults'),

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
  popoverWiki: $('popoverWiki'),
  popoverDict: $('popoverDict'),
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

function sourceTypeLabel(type, meta = null) {
  if (type === 'pdf-multicol') {
    const n = Number(meta?.maxCols) || Number(String(meta?.layout || '').match(/^(\d+)-column/)?.[1]) || 0;
    return n >= 3 ? `PDF ${n} cột` : 'PDF nhiều cột';
  }
  const map = {
    'pdf-2col': 'PDF 2 cột',
    pdf: 'PDF',
    tex: 'LaTeX (.tex)',
    docx: 'DOCX',
    scan: 'PDF quét (OCR)',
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

const isStorageError = (err) => err?.code === 'STORAGE_FULL' || err?.code === 'DOC_TOO_LARGE';

function newDocumentId() {
  return 'doc-' + Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
}

function setSaveStatus(status) {
  // short text (the pane header is narrow); the detail is in the tooltip
  const [text, color, detail] =
    status === 'error'
      ? ['Chưa lưu được', 'var(--danger)', 'Máy chủ chưa lưu tài liệu này']
      : status === 'saving'
        ? ['Đang lưu...', 'var(--text-muted)', '']
        : ['Đã lưu', 'var(--success)', state.storageEngine === 'mongodb' ? `Đã đồng bộ MongoDB (${state.storageDb})` : 'Đã lưu lịch sử'];
  els.saveIndicator.textContent = text;
  els.saveIndicator.style.color = color;
  els.saveIndicator.title = detail;
  els.saveIndicator.classList.toggle('is-error', status === 'error');
}

/* ==========================================================================
   HEAVY PDF MULTI-STAGE LOADING ANIMATION (0% -> 100% Live Percentage)
   ========================================================================== */
function setLoaderProgress(pct, subtitle = null, { allowReset = false } = {}) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  const cur = parseFloat(els.loaderProgressBar?.style.width || '0') || 0;
  const next = allowReset ? clamped : Math.max(cur, clamped);
  if (els.loaderProgressBar) els.loaderProgressBar.style.width = `${next}%`;
  if (els.loaderPercent) els.loaderPercent.textContent = `${next}%`;
  if (subtitle && els.loaderSubtitle) els.loaderSubtitle.textContent = subtitle;
}

let liveBarTimer = null;

/** `done`: the job is over, so no spinner and the button only closes the bar. */
function setLiveTranslateProgress(pct, text = '', visible = true, done = false) {
  if (!els.liveTranslateBar) return;
  clearTimeout(liveBarTimer); // a newer update is never hidden by an older job's timer
  els.liveTranslateBar.classList.toggle('hidden', !visible);
  els.liveTranslateBar.classList.toggle('is-done', done);
  if (els.cancelTranslateBtn) els.cancelTranslateBtn.textContent = done ? 'Đóng' : 'Dừng dịch';
  const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
  if (els.liveTranslatePct) els.liveTranslatePct.textContent = `${clamped}%`;
  if (els.liveTranslateFill) els.liveTranslateFill.style.width = `${clamped}%`;
  if (text && els.liveTranslateText) els.liveTranslateText.textContent = text;
}

async function runHeavyLoader(title, subtitle, asyncTask) {
  els.loaderTitle.textContent = title;
  els.loaderSubtitle.textContent = subtitle;
  els.pdfLoadingOverlay.classList.remove('hidden');

  const steps = [...els.loaderSteps.querySelectorAll('li')];
  const updateStage = (stageIdx, minPct) => {
    setLoaderProgress(minPct);
    steps.forEach((li, i) => {
      li.classList.toggle('done', i < stageIdx);
      li.classList.toggle('active', i === stageIdx);
    });
  };

  setLoaderProgress(0, subtitle, { allowReset: true });
  const t0 = setTimeout(() => updateStage(0, 8), 80);
  const t1 = setTimeout(() => updateStage(1, 20), 450);
  const t2 = setTimeout(() => updateStage(2, 32), 1000);
  const t3 = setTimeout(() => updateStage(3, 42), 1800);

  try {
    const [result] = await Promise.all([
      asyncTask(),
      new Promise((r) => setTimeout(r, 900))
    ]);
    updateStage(4, 100);
    await new Promise((r) => setTimeout(r, 220));
    return result;
  } finally {
    clearTimeout(t0);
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
        <span class="type-tag">${escapeHtml(sourceTypeLabel(doc.sourceType, doc.sourceMeta))}</span>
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
          if (state.documents[0]) {
            selectDocument(state.documents[0]);
            renderFolders();
            showToast('Đã xóa tài liệu khỏi lịch sử');
            return;
          }
          state.activeDoc = null;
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

function extractAndStripPdfAssets(blocks) {
  const assetsMap = new Map();
  const leanBlocks = (blocks || []).map((b) => {
    if (b.imageUrl || b.logoUrl || b.glyphCrop) {
      assetsMap.set(b.id, {
        imageUrl: b.imageUrl || null,
        logoUrl: b.logoUrl || null,
        glyphCrop: b.glyphCrop || null
      });
      const copy = { ...b };
      delete copy.imageUrl;
      delete copy.logoUrl;
      if (copy.glyphCrop) copy.glyphDamaged = true; // the picture of the paragraph stays in memory only
      delete copy.glyphCrop;
      return copy;
    }
    return b;
  });
  return { leanBlocks, assetsMap };
}

function setDocumentPdfAssets(docId, assetsMap) {
  if (!docId) return;
  const scoped = new Map();
  if (assetsMap instanceof Map) {
    assetsMap.forEach((asset, blockId) => scoped.set(blockId, asset));
  }
  state.pdfAssetCache.set(String(docId), scoped);
}

const figImgCache = new Map(); // figureCacheKey -> translated figure dataUrl
const figImgPending = new Map(); // figureCacheKey -> promise that settles when that figure is composed

/** Figure image with translated labels painted over it (falls back to the original until composed). */
function getTargetFigureUrl(block, originalUrl) {
  if (!figureNeedsComposition(block)) return originalUrl;
  return figImgCache.get(figureCacheKey(block)) || originalUrl;
}

async function warmFigureCache(doc, concurrency = isLowMemoryDevice() ? 1 : 4) {
  if (!doc || !Array.isArray(doc.blocks)) return false;
  const stack = getDocFontStack(doc) || undefined;
  const jobs = [];
  const others = []; // already being composed by an earlier call: wait for those too
  for (const b of doc.blocks) {
    if (!figureNeedsComposition(b)) continue;
    const key = figureCacheKey(b);
    if (figImgCache.has(key)) continue;
    if (figImgPending.has(key)) {
      others.push(figImgPending.get(key));
      continue;
    }
    const { imageUrl } = getBlockAsset(b, doc.id);
    if (!imageUrl) continue;
    let done;
    figImgPending.set(key, new Promise((resolve) => { done = resolve; }));
    jobs.push({ b, key, imageUrl, done });
  }
  if (!jobs.length) {
    await Promise.all(others);
    return false;
  }

  let changed = false;
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const { b, key, imageUrl, done } = jobs[cursor++];
      try {
        const url = await composeTranslatedFigure(imageUrl, b.figTexts, stack, { tableMode: Boolean(b.isTableImage) });
        figImgCache.set(key, url);
        changed = true;
        document.querySelectorAll('img[data-fig-id]').forEach((img) => {
          if (img.dataset.figId === b.id) img.src = url;
        });
      } catch {
        // keep original figure if composition fails
      } finally {
        figImgPending.delete(key);
        done();
      }
    }
  };
  await Promise.all([...Array.from({ length: Math.min(concurrency, jobs.length) }, worker), ...others]);
  return changed;
}

function getBlockAsset(block, docId = state.activeDoc?.id) {
  const scoped = docId ? state.pdfAssetCache.get(String(docId)) : null;
  const cached = scoped ? scoped.get(block.id) : null;
  return {
    imageUrl: block.imageUrl || cached?.imageUrl || null,
    logoUrl: block.logoUrl || cached?.logoUrl || null,
    glyphCrop: block.glyphCrop || cached?.glyphCrop || null
  };
}

/** Width of a figure as a share of the page (from the original layout): the page mirror draws the picture at that size instead of stretching it to the column. */
function figWidthAttr(block) {
  const w = Number(block?.pdfLayout?.wPct);
  return w > 3 && w <= 100 && !block.isMathImage ? ` data-w-pct="${w.toFixed(1)}"` : '';
}

function renderBlockInner(block, side) {
  const value = side === 'source' ? block.source : (block.translated || block.source);
  const isTarget = side === 'target';

  if (block.type === 'figure') {
    if (isTarget && block.mathTex) return mathEquationHtml(block);
    const { imageUrl } = getBlockAsset(block);
    if (!imageUrl) return `<div style="font-size:12px;color:var(--text-muted);text-align:center;">[Hình minh họa gốc]</div>`;
    return `<div class="paper-figure-wrap"><img class="paper-figure-img" data-fig-id="${block.id}" src="${side === 'target' ? getTargetFigureUrl(block, imageUrl) : imageUrl}" alt="Hình minh họa"${mathImgAttrs(block)} /></div>`;
  }

  if (block.type === 'masthead') {
    const { logoUrl } = getBlockAsset(block);
    return formatMastheadHtml(value, logoUrl);
  }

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

  const immersiveSrcHtml =
    isTarget &&
    state.viewMode === 'immersive' &&
    typeof block.source === 'string' &&
    block.source.trim() &&
    block.source.trim() !== String(value || '').trim()
      ? `<div class="immersive-src-line">${escapeHtml(block.source)}</div>`
      : '';

  if (isTarget && state.showDiff && block.edited && state.aiBlockOriginals.has(block.id)) {
    const diff = computeWordDiff(state.aiBlockOriginals.get(block.id), value);
    return `${actionsHtml}${immersiveSrcHtml}<div class="diff-block-view">${diff.html}</div>`;
  }

  if (block.type === 'reference' && block.refNumber) {
    return `${actionsHtml}${immersiveSrcHtml}<strong>${escapeHtml(block.refNumber)}</strong> ${renderRichAcademicText(value, state.glossary, isTarget)}`;
  }
  if (block.type === 'bullet') {
    return `${actionsHtml}${immersiveSrcHtml}• ${formatLeadInRichText(value, state.glossary, isTarget)}`;
  }
  if (block.type === 'note-line') {
    return `${actionsHtml}${immersiveSrcHtml}${formatLeadInRichText(value, state.glossary, isTarget)}`;
  }

  return `${actionsHtml}${immersiveSrcHtml}${renderRichAcademicText(value, state.glossary, isTarget)}`;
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

  if (side !== 'target' || block.type === 'math' || block.type === 'table' || block.type === 'figure' || block.type === 'masthead') return;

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

function isPdfDoc(doc) {
  if (!doc) return false;
  return Boolean(
    doc.sourceType === 'pdf' ||
      doc.sourceType === 'pdf-2col' ||
      doc.sourceType === 'pdf-multicol' ||
      doc.sourceMeta?.hasVisualPdf ||
      doc.sourceMeta?.hasOriginalPdf ||
      (doc.blocks || []).some((b) => b.pdfLayout?.page)
  );
}

function buildFallbackPageMetaList(doc) {
  const saved = doc?.sourceMeta?.pagesMeta;
  if (Array.isArray(saved) && saved.length > 0) return saved;
  const pageNums = [...new Set((doc?.blocks || []).map((b) => b.pdfLayout?.page).filter(Boolean))].sort((a, b) => a - b);
  return pageNums.map((p) => {
    const pBlks = (doc?.blocks || []).filter((b) => b.pdfLayout?.page === p);
    const colCount = pBlks.reduce(
      (m, b) => Math.max(m, b.pdfLayout?.pageColCount || b.pdfLayout?.colCount || (b.pdfLayout?.isTwoColPage ? 2 : 1)),
      1
    );
    return {
      pageNum: p,
      runningHeader: '',
      runningFooterPage: `Trang ${p}`,
      isTwoCol: colCount >= 2,
      colCount
    };
  });
}

function isDocumentBodyLoaded(doc) {
  return Boolean(doc && doc.blocksLoaded !== false && Array.isArray(doc.blocks));
}

async function ensureDocumentLoaded(doc) {
  if (!doc?.id || isDocumentBodyLoaded(doc) || state.docLoadingIds.has(doc.id)) return doc;
  state.docLoadingIds.add(doc.id);
  if (state.activeDoc?.id === doc.id) renderWorkspacePanes();
  try {
    const full = await api.getDocument(doc.id);
    if (full && Array.isArray(full.blocks)) {
      Object.assign(doc, full, { blocksLoaded: true });
      const idx = state.documents.findIndex((d) => d.id === doc.id);
      if (idx >= 0) state.documents[idx] = doc;
      if (state.activeDoc?.id === doc.id) state.activeDoc = doc;
    } else {
      doc.blocks = Array.isArray(doc.blocks) ? doc.blocks : [];
      doc.blocksLoaded = true;
    }
  } catch (err) {
    console.warn('Could not lazy-load document blocks:', err);
    if (!Array.isArray(doc.blocks)) doc.blocks = [];
    doc.blocksLoaded = true;
  } finally {
    state.docLoadingIds.delete(doc.id);
    if (state.activeDoc?.id === doc.id) {
      renderWorkspacePanes();
      if (isPdfDoc(state.activeDoc)) ensureOriginalPdfLoaded(state.activeDoc);
      schedulePrefetch(state.activeDoc);
    }
  }
  return doc;
}

const pdfLoads = new Map(); // docId -> promise of the load in progress
const pdfSaved = new Set(); // documents whose original PDF was stored in this session

/** Page pictures of papers no longer on screen are let go where the stored PDF can bring them back (one paper stays on a small device). */
function trimPdfVisuals() {
  const keep = isLowMemoryDevice() ? 1 : 3;
  for (const id of [...state.pdfVisualCache.keys()]) { // oldest first
    if (state.pdfVisualCache.size <= keep) break;
    if (id === state.activeDoc?.id) continue;
    if (!pdfSaved.has(id) && !state.documents.find((d) => d.id === id)?.sourceMeta?.hasOriginalPdf) continue;
    state.pdfVisualCache.delete(id);
    state.pdfAssetCache.delete(String(id));
  }
}

function ensureOriginalPdfLoaded(doc) {
  if (!doc?.id || !isPdfDoc(doc) || !isDocumentBodyLoaded(doc)) return Promise.resolve();
  if (pdfLoads.has(doc.id)) return pdfLoads.get(doc.id);
  if (state.pdfVisualCache.has(doc.id) || state.pdfLoadingDocs.has(doc.id) || state.pdfMissingDocs.has(doc.id)) {
    return Promise.resolve();
  }
  const load = loadOriginalPdfVisuals(doc).finally(() => pdfLoads.delete(doc.id));
  pdfLoads.set(doc.id, load);
  return load;
}

async function loadOriginalPdfVisuals(doc) {
  state.pdfLoadingDocs.add(doc.id);
  if (state.activeDoc?.id === doc.id) renderWorkspacePanes();

  try {
    const buf = await api.fetchDocumentPdf(doc.id);
    if (!buf || buf.byteLength === 0) {
      state.pdfMissingDocs.add(doc.id);
      return;
    }
    const { visualPages, assetsMap } = await renderOriginalPdfVisualsFromBuffer(buf, doc);
    state.pdfVisualCache.set(doc.id, visualPages);
    setDocumentPdfAssets(doc.id, assetsMap);
    state.pdfMissingDocs.delete(doc.id);
    schedulePdfPrewarm();
  } catch (err) {
    console.warn('Could not restore original PDF binary:', err);
    state.pdfMissingDocs.add(doc.id);
  } finally {
    state.pdfLoadingDocs.delete(doc.id);
    if (state.activeDoc?.id === doc.id) renderWorkspacePanes();
  }
}

async function attachOriginalPdfToExistingDoc(doc, file) {
  if (!doc?.id || !file) return;
  if (!/\.pdf$/i.test(file.name)) {
    showToast('Vui lòng chọn đúng file PDF gốc (.pdf)');
    return;
  }
  state.pdfLoadingDocs.add(doc.id);
  state.pdfMissingDocs.delete(doc.id);
  renderWorkspacePanes();
  try {
    const buf = await file.arrayBuffer();
    const { visualPages, assetsMap } = await renderOriginalPdfVisualsFromBuffer(buf, doc);
    state.pdfVisualCache.set(doc.id, visualPages);
    setDocumentPdfAssets(doc.id, assetsMap);
    await api.uploadDocumentPdf(doc.id, buf);
    doc.sourceMeta = { ...(doc.sourceMeta || {}), hasOriginalPdf: true, hasVisualPdf: true };
    await persistActiveDocument();
    showToast(`Đã gắn & lưu nguyên bản file PDF gốc "${file.name}" lên hệ thống`);
  } catch (err) {
    state.pdfMissingDocs.add(doc.id);
    showToast(`Không thể đọc file PDF gốc: ${err.message}`);
  } finally {
    state.pdfLoadingDocs.delete(doc.id);
    if (state.activeDoc?.id === doc.id) renderWorkspacePanes();
  }
}

function updateCloseDocButtonState() {
  if (!els.closeActiveDocBtn) return;
  const hasOpenWork = Boolean(state.activeDoc || state.inputMode === 'paste');
  els.closeActiveDocBtn.classList.toggle('hidden', !hasOpenWork);
}

function closeActiveDocument() {
  if (!state.activeDoc && state.inputMode !== 'paste') return;
  state.activeDoc = null;
  state.editingBlockId = null;
  state.inputMode = 'document';
  els.modeDocumentBtn.classList.add('active');
  els.modePasteBtn.classList.remove('active');
  els.sourcePane.classList.remove('hidden');
  els.pasteEditorPane.classList.add('hidden');
  els.summaryDrawer?.classList.add('hidden');
  els.glossaryDrawer?.classList.add('hidden');
  els.auditDrawer?.classList.add('hidden');
  els.chatPaperDrawer?.classList.add('hidden');
  els.citationTooltip?.classList.add('hidden');
  els.selectionPopover?.classList.add('hidden');
  state.speechReader?.stop();
  renderHistory();
  renderWorkspacePanes();
  showToast('Đã đóng tài liệu đang mở (file vẫn được lưu trong Lịch sử bản dịch)');
}

function setMobilePaneView(pane) {
  if (!els.mobilePaneTabs || !els.workspace) return;
  els.mobilePaneTabs.querySelectorAll('.pane-tab').forEach((t) => {
    t.classList.toggle('active', t.dataset.pane === pane);
  });
  els.workspace.classList.remove('mobile-show-source', 'mobile-show-target');
  if (pane === 'source') els.workspace.classList.add('mobile-show-source');
  if (pane === 'target') els.workspace.classList.add('mobile-show-target');
}

function syncMobilePaneVisibility() {
  const isWelcome = !state.activeDoc && state.inputMode !== 'paste';
  els.mobilePaneTabs?.classList.toggle('hidden-on-welcome', isWelcome);

  if (window.innerWidth <= 720 && !isWelcome) {
    if (state.inputMode === 'paste') {
      setMobilePaneView('source');
    } else if (
      !els.workspace.classList.contains('mobile-show-source') &&
      !els.workspace.classList.contains('mobile-show-target')
    ) {
      // On narrow phones default to full-screen Translated pane so user doesn't get cramped stacked panes
      setMobilePaneView('target');
    }
  } else if (window.innerWidth > 960) {
    els.workspace.classList.remove('mobile-show-source', 'mobile-show-target');
  }
}

function renderWorkspacePanes() {
  updateCloseDocButtonState();
  syncMobilePaneVisibility();
  const doc = state.activeDoc;
  if (!doc) refreshQualityAuditBadge();
  if (!doc && state.inputMode !== 'paste') {
    els.docTitleInput.value = '';
    els.docMetaChips.innerHTML = `<span class="meta-chip">Sẵn sàng nhận PDF · .TEX · DOCX · Markdown</span>`;
    els.sourceStats.textContent = '0 từ · 0 ký tự';
    els.pdfViewSwitch.classList.add('hidden');
    els.workspace.classList.add('is-welcome-state');
    els.studioWelcome?.classList.remove('hidden');
    return;
  }

  els.workspace.classList.remove('is-welcome-state');
  els.studioWelcome?.classList.add('hidden');

  if (!doc) {
    els.targetPane.innerHTML = `<p style="color:var(--text-muted);text-align:center;margin-top:64px;font-family:var(--font-ui);font-size:13.5px;">Bản dịch đối chiếu song ngữ sẽ hiển thị tại đây sau khi bạn nhấn <strong>Phân tích cấu trúc &amp; Dịch ngay</strong>.</p>`;
    return;
  }

  // Update header metadata
  els.docTitleInput.value = doc.title || '';
  els.sourceLangSelect.value = doc.sourceLang || 'auto';
  els.targetLangSelect.value = doc.targetLang || 'vi';
  els.domainSelect.value = doc.domain || 'general';
  els.toneSelect.value = doc.tone || 'formal';

  els.sourceLangBadge.textContent = (doc.sourceLang || 'AUTO').toUpperCase();
  els.targetLangBadge.textContent = (doc.targetLang || 'VI').toUpperCase();

  const meta = doc.sourceMeta || {};
  const layoutCols = Number(meta.maxCols) || Number(String(meta.layout || '').match(/^(\d+)-column/)?.[1]) || (meta.layout === '2-column' ? 2 : 1);
  els.docMetaChips.innerHTML = `
    <span class="meta-chip accent">${escapeHtml(sourceTypeLabel(doc.sourceType, meta))}</span>
    ${meta.pages ? `<span class="meta-chip">${meta.pages} trang</span>` : ''}
    ${layoutCols >= 2 ? `<span class="meta-chip">Bố cục ${layoutCols} cột</span>` : ''}
    <span class="meta-chip">Bảo toàn LaTeX & Bảng</span>
    ${isPdfDoc(doc) && meta.hasOriginalPdf && (meta.extractVersion || 0) < EXTRACT_VERSION
      ? '<button type="button" class="meta-chip" data-reextract="1" style="cursor:pointer;border:1px solid #d97706;color:#b45309;background:#fffbeb" title="Tài liệu được đọc bằng phiên bản cũ nên có thể còn lỗi chữ, cột, đầu/chân trang. Bấm để đọc lại PDF gốc và dịch lại (tính 1 lượt dịch).">Bản đọc PDF cũ · bấm để cập nhật &amp; dịch lại</button>'
      : ''}
  `;
  const reextractBtn = els.docMetaChips.querySelector('[data-reextract]');
  if (reextractBtn) reextractBtn.addEventListener('click', () => translateActiveDocument(true));

  if (!isDocumentBodyLoaded(doc)) {
    els.sourceStats.textContent = doc.blockCount ? `${doc.blockCount} đoạn · Đang tải...` : 'Đang tải nội dung...';
    els.pdfViewSwitch.classList.add('hidden');
    els.sourcePane.classList.remove('pdf-visual-mode');
    els.targetPane.classList.remove('pdf-visual-mode');
    const loadingHtml = `<div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:64px 20px;color:var(--text-muted);font-family:var(--font-ui);font-size:13.5px;"><span class="spinner-inline" aria-hidden="true"></span><span>Đang tải nội dung tài liệu...</span></div>`;
    els.sourcePane.innerHTML = loadingHtml;
    els.targetPane.innerHTML = loadingHtml;
    if (!state.docLoadingIds.has(doc.id)) ensureDocumentLoaded(doc);
    return;
  }

  // Word/Char count
  const { words, chars } = countWordsAndChars(getAllSourceText(doc));
  els.sourceStats.textContent = `${words.toLocaleString('vi-VN')} từ · ${chars.toLocaleString('vi-VN')} ký tự`;

  // Check if this document is a PDF — Left Pane ALWAYS preserves the original PDF file!
  els.workspace.classList.toggle('view-mode-focus', state.viewMode === 'focus');
  els.workspace.classList.toggle('view-mode-immersive', state.viewMode === 'immersive');
  updateDiffToggleVisibility();

  const pdfDoc = isPdfDoc(doc);
  const visualPages = state.pdfVisualCache.get(doc.id);
  const hasVisual = Boolean(visualPages && visualPages.length > 0);
  els.pdfViewSwitch.classList.toggle('hidden', !hasVisual);
  els.pdfVisualModeBtn.classList.toggle('active', state.pdfViewMode === 'visual');
  els.pdfTextModeBtn.classList.toggle('active', state.pdfViewMode === 'text');

  if (pdfDoc && state.pdfViewMode === 'visual' && state.viewMode !== 'immersive') {
    if (hasVisual) {
      renderVisualPdfPanes(doc, visualPages);
      refreshQualityAuditBadge();
      return;
    }
    // Kick off automatic restoration from IndexedDB / MongoDB Atlas pdf_files
    if (!state.pdfLoadingDocs.has(doc.id) && !state.pdfMissingDocs.has(doc.id)) {
      ensureOriginalPdfLoaded(doc);
    }
    renderPdfRehydratingPanes(doc);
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
   PUBLICATION-GRADE REFLOWABLE A4 PAPER MIRROR RENDERER (v4)
   - Left pane: Original PDF high-DPI canvas sheets with interactive hover boxes
   - Right pane: 100% uniform-font, zero-clip, zero-overlap reflowable A4 mirror
     with cropped original logos/figures, native HTML tables & hanging references
   ========================================================================== */
function formatLeadInRichText(text, glossary = [], highlightGlossary = true) {
  const s = String(text || '').trim();
  // If the text already carries explicit inline bold/italic markup at the start, respect the exact original styling
  if (/^\*{2,3}/.test(s)) {
    return renderRichAcademicText(s, glossary, highlightGlossary);
  }
  // Bold concise lead-in labels before ':' (e.g. "Ánh xạ trực tiếp: ...", "Tài trợ: ...", "Tác giả liên hệ: ...")
  const colonIdx = s.indexOf(':');
  if (colonIdx > 1 && colonIdx <= 68 && !/^https?$/i.test(s.slice(0, colonIdx))) {
    const lead = s.slice(0, colonIdx + 1);
    const rest = s.slice(colonIdx + 1).trim();
    if (rest.length > 0 && !lead.includes('://')) {
      return `<strong>${escapeHtml(lead)}</strong> ${renderRichAcademicText(rest, glossary, highlightGlossary)}`;
    }
  }
  return renderRichAcademicText(s, glossary, highlightGlossary);
}

const UNICODE_SUP_DIGITS = '\u2070\u00B9\u00B2\u00B3\u2074\u2075\u2076\u2077\u2078\u2079';
const UNICODE_SUP_LETTERS = {
  '\u1D43': 'a', '\u1D47': 'b', '\u1D9C': 'c', '\u1D48': 'd', '\u1D49': 'e', '\u1DA0': 'f',
  '\u1D4D': 'g', '\u02B0': 'h', '\u2071': 'i', '\u02B2': 'j', '\u1D4F': 'k', '\u02E1': 'l',
  '\u1D50': 'm', '\u207F': 'n', '\u1D52': 'o', '\u1D56': 'p', '\u02B3': 'r', '\u02E2': 's',
  '\u1D57': 't', '\u1D58': 'u', '\u1D5B': 'v', '\u02B7': 'w', '\u02E3': 'x', '\u02B8': 'y', '\u1DBB': 'z'
};

function decodeUnicodeSup(s) {
  return String(s || '')
    .replace(/[\u2070\u00B9\u00B2\u00B3\u2074-\u2079]/g, (c) => {
      const idx = UNICODE_SUP_DIGITS.indexOf(c);
      return idx >= 0 ? String(idx) : c;
    })
    .replace(/[\u1D43-\u1DBB\u02B0-\u02E3\u2071\u207F]/g, (c) => UNICODE_SUP_LETTERS[c] || c);
}

function formatAuthorSuperscripts(text) {
  let html = escapeHtml(String(text || '').trim());
  // 1) Convert Unicode superscript clusters (¹²³⁴⁵⁶, ᵃᵇᶜ) into crisp uniform HTML <sup>
  html = html.replace(
    /([\u00B9\u00B2\u00B3\u2070\u2074-\u2079\u1D43\u1D47\u1D9C\u1D48\u1D49\u1DA0\u1D4D\u02B0\u2071\u1D4F\u02E1\u1D50\u207F\u1D52\u1D56\u02B3\u02E2\u1D57\u1D58\u1D5B]+(?:[,–-][\u00B9\u00B2\u00B3\u2070\u2074-\u2079\u1D43\u1D47\u1D9C\u1D48]+)*)/g,
    (m) => `<sup>${decodeUnicodeSup(m)}</sup>`
  );
  // 2) Convert plain trailing affiliation digits on author names (supports ALL Unicode letters incl. Turkish ş/ğ/İ & ALL separators · • , ; and ✉ * † ‡)
  html = html.replace(
    /(\p{L})\s*([1-9](?:[,–-][1-9])*(?:\s*[*†‡])?)(?=\s*(?:[·•,;&✉*†‡]|and\b|$))/gu,
    '$1<sup>$2</sup>'
  );
  return html;
}

function formatAffiliationHtml(text, glossary = [], highlightGlossary = false) {
  const s = String(text || '').trim();
  if (/^(Corresponding Author|Tác giả liên hệ)/i.test(s)) {
    return formatLeadInRichText(s, glossary, highlightGlossary);
  }
  const m = s.match(/^(\d+)\s*([\s\S]+)$/);
  if (m) {
    return `<sup>${escapeHtml(m[1])}</sup>${renderRichAcademicText(m[2].trim(), glossary, highlightGlossary)}`;
  }
  return renderRichAcademicText(s, glossary, highlightGlossary);
}

function formatMastheadHtml(text, logoUrl) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const textHtml = lines
    .map((ln, idx) =>
      idx === 0
        ? `<div class="mast-journal-name">${escapeHtml(ln)}</div>`
        : `<div>${escapeHtml(ln)}</div>`
    )
    .join('');
  const logoHtml = logoUrl
    ? `<img class="paper-masthead-logo" src="${logoUrl}" alt="Journal Logo" />`
    : '';
  return `<div class="paper-masthead"><div class="paper-masthead-text">${textHtml}</div>${logoHtml}</div>`;
}

function formatSectionTagText(text) {
  return String(text || '')
    .replace(/^\|\s*/, '')
    .trim();
}

function formatFooterPageLabel(rawFooter, targetLang, fallbackNum, totalPages) {
  const raw = String(rawFooter || '').trim();
  if (raw) {
    if (targetLang === 'vi') {
      return raw.replace(/^Page\b/i, 'Trang');
    }
    return raw;
  }
  return `Trang ${fallbackNum} / ${totalPages}`;
}

function isNumericCell(val) {
  const s = String(val || '').trim();
  return /^[-+]?\d+(?:[.,]\d+)?%?(?:\s*[–-]\s*\d+(?:[.,]\d+)?%?)?$/.test(s) || /^n\s*=\s*\d+$/i.test(s);
}

function renderPaperTableHtml(tbl, glossary = [], highlightGlossary = false) {
  if (!tbl || !Array.isArray(tbl.headers)) return '';
  const rows = tbl.rows || [];
  // Auto-center columns where the majority of body cells are pure numbers / percentages
  const centeredCols = tbl.headers.map((_, cIdx) => {
    if (rows.length === 0) return false;
    const numericCount = rows.filter((r) => isNumericCell(r[cIdx])).length;
    return numericCount >= Math.ceil(rows.length * 0.65);
  });

  const ths = tbl.headers
    .map((h, cIdx) => {
      const align = centeredCols[cIdx] ? ' style="text-align:center;"' : '';
      return `<th${align}>${renderRichAcademicText(h, glossary, highlightGlossary)}</th>`;
    })
    .join('');

  const trs = rows
    .map(
      (row) =>
        `<tr>${row
          .map((cell, cIdx) => {
            const align = centeredCols[cIdx] ? ' style="text-align:center;"' : '';
            return `<td${align}>${renderRichAcademicText(cell, glossary, highlightGlossary)}</td>`;
          })
          .join('')}</tr>`
    )
    .join('');

  return `<div class="paper-table-wrap"><table class="paper-table"><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`;
}

/** Equation images keep the size they have on the original page (relative to the text column) instead of stretching to the full width. */
function mathImgAttrs(block) {
  if (!block.isMathImage) return '';
  // wPct is a share of the PAGE; the picture sits in a column, so compare it with the text width of that column (0.8 of its share)
  const L = block.pdfLayout || {};
  const inColumn = (L.colCount || 1) >= 2 && L.colZone && L.colZone !== 'full';
  const base = inColumn ? (L.colWidthsPct?.[L.colIndex] ?? 100 / L.colCount) * 0.8 : 88;
  const w = Math.max(18, Math.min(100, Math.round(((L.wPct || 80) / base) * 100)));
  return ` style="width:${w}%;max-width:100%;max-height:none"`;
}

/** A transcribed equation (LaTeX read by Gemini Vision from its picture), typeset with KaTeX. */
function mathEquationHtml(block) {
  const tex = block.mathTexTranslated || block.mathTex;
  // the equation number sits in its own cell at the right, so it can never overlap the formula; the formula is shrunk to fit its column
  return `<div class="math-box math-eq" style="background:none;border-left:none;padding:4px 0;display:flex;align-items:center;gap:10px"><div class="math-eq-body" style="flex:1;min-width:0;overflow:hidden;text-align:center;font-size:.88em">${renderLatex(tex, true)}</div>${block.mathNo ? `<span class="math-eq-no" style="flex:none">(${escapeHtml(block.mathNo)})</span>` : ''}</div>`;
}

/** Shrink any typeset equation that is wider than its column (KaTeX sizes are em-based, so a smaller font-size scales the whole formula). */
function fitMathEquations(root = document) {
  root.querySelectorAll('.math-eq-body').forEach((body) => {
    const k = body.querySelector('.katex');
    if (!k || !body.clientWidth) return;
    body.style.fontSize = '.88em';
    // natural width of the formula, measured on an off-screen copy that is allowed to be as wide as it wants
    const probe = document.createElement('div');
    probe.className = 'math-fit-probe';
    probe.style.cssText = `position:absolute;visibility:hidden;left:-99999px;top:0;width:max-content;white-space:nowrap;font-size:${getComputedStyle(body).fontSize}`;
    probe.innerHTML = body.innerHTML;
    document.body.appendChild(probe);
    const html = probe.querySelector('.katex-html');
    let need = 0;
    if (html) {
      // union of every descendant box: nothing the formula draws (stacked cells, scripts, braces) may be missed
      const base = html.getBoundingClientRect();
      let left = base.left;
      let right = base.left;
      html.querySelectorAll('*').forEach((n) => {
        const r = n.getBoundingClientRect();
        if (r.width > 0) {
          left = Math.min(left, r.left);
          right = Math.max(right, r.right);
        }
      });
      need = right - left;
    }
    probe.remove();
    const have = body.clientWidth;
    if (need > have + 1) body.style.fontSize = `${Math.max(0.45, 0.88 * (have / need) * 0.98).toFixed(3)}em`;
  });
}
let fitMathTimer = 0;
function scheduleFitMath() {
  clearTimeout(fitMathTimer);
  // measure only once the KaTeX web fonts are in: with the fallback font the formulas look narrower than they really are
  fitMathTimer = setTimeout(() => (document.fonts?.ready || Promise.resolve()).then(() => fitMathEquations()), 60);
}

function buildPaperBlockInnerHtml(block, glossary = [], highlightGlossary = true) {
  const val = block.translated || block.source;
  const { imageUrl, logoUrl } = getBlockAsset(block);
  if (block.type === 'pagenote') {
    return imageUrl
      ? `<div class="paper-pagenote"><img class="paper-pagenote-img" src="${imageUrl}" alt="" style="max-width:100%;height:auto" /></div>`
      : `<p class="paper-pagenote" style="font-size:0.85em">${escapeHtml(val)}</p>`;
  }

  if (block.type === 'masthead') {
    return formatMastheadHtml(val, logoUrl);
  }
  if (block.type === 'figure') {
    if (block.mathTex) return mathEquationHtml(block);
    if (!imageUrl) return '';
    return `<div class="paper-figure-wrap"><img class="paper-figure-img" data-fig-id="${block.id}"${figWidthAttr(block)} src="${getTargetFigureUrl(block, imageUrl)}" alt="${block.isMathImage ? 'Công thức' : 'Hình minh họa'}" loading="lazy" decoding="async"${mathImgAttrs(block)} /></div>`;
  }
  if (block.type === 'table') {
    return renderPaperTableHtml(val, glossary, highlightGlossary);
  }
  if (block.type === 'math') {
    return `<div class="math-box">${renderLatex(val, true)}</div>`;
  }
  if (block.type === 'section-tag') {
    return `<div class="paper-section-tag">${escapeHtml(formatSectionTagText(val))}</div>`;
  }
  if (block.type === 'title') {
    return `<h1 class="paper-title">${renderRichAcademicText(val, glossary, highlightGlossary)}</h1>`;
  }
  // pieces of a side-by-side author block are centred under one another, as on the page
  const centred = block.pdfLayout?.align === 'center' ? ' style="text-align:center"' : '';
  if (block.type === 'authors') {
    return `<div class="paper-authors"${centred}>${formatAuthorSuperscripts(val)}</div>`;
  }
  if (block.type === 'affiliation') {
    const isCorr = /^(Corresponding Author|Tác giả liên hệ)/i.test(String(val || '').trim());
    return `<div class="paper-affiliation ${isCorr ? 'is-corresponding' : ''}"${centred}>${formatAffiliationHtml(val, glossary, highlightGlossary)}</div>`;
  }
  if (block.type === 'info-bar') {
    return `<div class="paper-info-bar">${renderRichAcademicText(val, glossary, highlightGlossary)}</div>`;
  }
  if (block.type === 'heading') {
    const hStyle = block.pdfLayout?.isItalic && !block.pdfLayout?.isBold ? ' style="font-style:italic;font-weight:600;"' : block.pdfLayout?.isItalic ? ' style="font-style:italic;"' : '';
    return `<h2 class="paper-heading"${hStyle}>${renderRichAcademicText(val, glossary, highlightGlossary)}</h2>`;
  }
  if (block.type === 'caption') {
    return `<div class="paper-caption">${renderRichAcademicText(val, glossary, highlightGlossary)}</div>`;
  }
  if (block.type === 'bullet') {
    return `<div class="paper-bullet"><span class="paper-bullet-dot">•</span><div>${formatLeadInRichText(val, glossary, highlightGlossary)}</div></div>`;
  }
  if (block.type === 'note-line') {
    return `<div class="paper-note-line">${formatLeadInRichText(val, glossary, highlightGlossary)}</div>`;
  }
  if (block.type === 'reference') {
    if (block.refNumber) {
      return `<div class="paper-ref-row"><span class="paper-ref-num">${escapeHtml(block.refNumber)}</span><div>${renderRichAcademicText(val, glossary, highlightGlossary)}</div></div>`;
    }
    return `<div class="paper-ref-row no-num">${renderRichAcademicText(val, glossary, highlightGlossary)}</div>`;
  }
  if (block.type === 'copyright') {
    return `<div class="paper-copyright">${renderRichAcademicText(val, glossary, false)}</div>`;
  }
  if (state.showDiff && block.edited && state.aiBlockOriginals.has(block.id)) {
    const diff = computeWordDiff(state.aiBlockOriginals.get(block.id), val);
    return `<p class="paper-paragraph">${diff.html}</p>`;
  }
  const indented = block.pdfLayout?.hasIndent ? 'indented' : '';
  const hasInlineStar = typeof val === 'string' && /\*/.test(val);
  const pStyle = !hasInlineStar && block.pdfLayout?.isItalic && block.pdfLayout?.isBold
    ? ' style="font-weight:700;font-style:italic;"'
    : !hasInlineStar && block.pdfLayout?.isBold
      ? ' style="font-weight:700;"'
      : !hasInlineStar && block.pdfLayout?.isItalic
        ? ' style="font-style:italic;"'
        : '';
  return `<p class="paper-paragraph ${indented}"${pStyle}>${renderRichAcademicText(val, glossary, highlightGlossary)}</p>`;
}

function buildGridTemplateFromBucket(colCount, colWidthsPct) {
  if (Array.isArray(colWidthsPct) && colWidthsPct.length === colCount && colWidthsPct.every((w) => Number(w) > 0)) {
    return colWidthsPct.map((w) => `minmax(0, ${Math.max(10, Number(w))}fr)`).join(' ');
  }
  return `repeat(${colCount}, minmax(0, 1fr))`;
}

/**
 * Renders blocks onto a paper sheet using exact vertical bands & dynamic N-column CSS Grid
 * (supports 1, 2, 3, 4, 5, 6+ columns AND mixed-column bands on the same page!)
 * — guaranteeing 1:1 column & vertical position alignment with the original PDF!
 */
function renderBlocksWithExactColumns(sheetBody, pageBlocks, isTwoCol, buildDomElRaw) {
  const hasExplicitCols = pageBlocks.some((b) => resolveBlockColIndex(b) >= 0);
  let activeFloatBottom = null;
  const buildDomEl = (block) => {
    const el = buildDomElRaw(block);
    if (!el || !el.classList) return el;
    const side = floatSideForFigure(block, pageBlocks);
    if (side) {
      el.classList.add('is-float', `is-float-${side}`);
      el.dataset.wPct = String(block.pdfLayout.wPct.toFixed(1));
      activeFloatBottom = block.pdfLayout.yPct + block.pdfLayout.hPct;
    } else if (activeFloatBottom !== null && block.pdfLayout && block.pdfLayout.yPct >= activeFloatBottom - 0.6) {
      el.classList.add('clear-float');
      activeFloatBottom = null;
    }
    return el;
  };

  if (!hasExplicitCols) {
    sheetBody.className = `paper-sheet-body ${isTwoCol ? 'is-two-col' : ''}`;
    for (const block of pageBlocks) {
      const el = buildDomEl(block);
      if (el) sheetBody.appendChild(el);
    }
    return;
  }

  sheetBody.className = 'paper-sheet-body has-band-layout';
  const bandOrder = [];
  const bands = new Map();
  let maxSheetCols = 2;

  for (const block of pageBlocks) {
    const bIdx = block.pdfLayout?.bandIndex ?? 0;
    const cIdx = resolveBlockColIndex(block);
    if (!bands.has(bIdx)) {
      bands.set(bIdx, { full: [], cols: new Map(), colCount: 1, colWidthsPct: null });
      bandOrder.push(bIdx);
    }
    const bucket = bands.get(bIdx);
    if (cIdx >= 0) {
      if (!bucket.cols.has(cIdx)) bucket.cols.set(cIdx, []);
      bucket.cols.get(cIdx).push(block);
      const declaredCols = Math.max(block.pdfLayout?.colCount || 2, cIdx + 1);
      if (declaredCols > bucket.colCount) bucket.colCount = declaredCols;
      if (!bucket.colWidthsPct && Array.isArray(block.pdfLayout?.colWidthsPct)) {
        bucket.colWidthsPct = block.pdfLayout.colWidthsPct;
      }
      if (bucket.colCount > maxSheetCols) maxSheetCols = bucket.colCount;
    } else {
      bucket.full.push(block);
    }
  }

  const parentSheet = sheetBody.closest('.paper-mirror-sheet');
  if (parentSheet) parentSheet.dataset.maxCols = String(maxSheetCols);

  bandOrder.sort((a, b) => a - b);

  for (const bIdx of bandOrder) {
    const bucket = bands.get(bIdx);
    if (bucket.full.length > 0) {
      const fullWrap = document.createElement('div');
      fullWrap.className = 'paper-full-band';
      for (const blk of bucket.full) {
        const el = buildDomEl(blk);
        if (el) fullWrap.appendChild(el);
      }
      if (fullWrap.childNodes.length > 0) sheetBody.appendChild(fullWrap);
    }
    if (bucket.cols.size > 0) {
      const colCount = Math.max(2, bucket.colCount);
      const grid = document.createElement('div');
      grid.className = colCount === 2 ? 'paper-multi-col-band paper-two-col-band' : 'paper-multi-col-band';
      grid.dataset.cols = String(colCount);
      grid.style.gridTemplateColumns = buildGridTemplateFromBucket(colCount, bucket.colWidthsPct);

      let anyChild = false;
      for (let c = 0; c < colCount; c++) {
        const colEl = document.createElement('div');
        colEl.className =
          colCount === 2
            ? c === 0
              ? 'paper-col paper-col-left'
              : 'paper-col paper-col-right'
            : `paper-col paper-col-${c}`;
        for (const blk of bucket.cols.get(c) || []) {
          const el = buildDomEl(blk);
          if (el) {
            colEl.appendChild(el);
            anyChild = true;
          }
        }
        grid.appendChild(colEl);
      }
      if (anyChild) sheetBody.appendChild(grid);
    }
  }
}

const SERIF_FAMILIES = new Set(['Times New Roman', 'Cambria', 'Georgia', 'Garamond', 'Palatino Linotype', 'Century Schoolbook']);
const MONO_FAMILIES = new Set(['Courier New']);

/** Real source font stack (e.g. Times New Roman) unless the user manually toggled serif/sans. */
function getDocFontStack(doc) {
  if (state.customFont) return fontStackFor(state.customFont, state.customFontCat);
  const fam = !state.pdfFontOverride ? doc?.sourceMeta?.docFontFamily : null;
  if (!fam) return null;
  const generic = MONO_FAMILIES.has(fam) ? 'monospace' : SERIF_FAMILIES.has(fam) ? 'serif' : 'sans-serif';
  const mid = generic === 'serif' ? '"Times New Roman", Georgia, ' : generic === 'sans-serif' ? 'Arial, ' : '';
  return `"${fam}", ${mid}${generic}`;
}

function getPaperMirrorFontClass(doc) {
  const mode = state.pdfFontOverride || doc?.sourceMeta?.docFontStyle || 'sans';
  return mode === 'serif' ? 'font-serif' : 'font-sans';
}

function renderPdfRehydratingPanes(doc) {
  els.sourcePane.classList.add('pdf-visual-mode');
  els.targetPane.classList.add('pdf-visual-mode');
  els.sourcePane.innerHTML = '';
  els.targetPane.innerHTML = '';

  const isLoading = state.pdfLoadingDocs.has(doc.id);
  const maxWidthPx = Math.round(780 * state.pdfZoom);
  const fontCls = getPaperMirrorFontClass(doc);
  warmFigureCache(doc);

  // LEFT PANE: NEVER convert original PDF into plain text blocks — show loading or 1-click reattach card!
  const leftCard = document.createElement('div');
  leftCard.className = 'pdf-restore-card';
  leftCard.style.maxWidth = `${maxWidthPx}px`;

  if (isLoading) {
    leftCard.innerHTML = `
      <div class="pdf-restore-spinner"></div>
      <h4>Đang khôi phục nguyên bản file PDF gốc...</h4>
      <p>Hệ thống đang tải lại các trang PDF gốc (${doc.sourceMeta?.pages || ''} trang) để đối chiếu song song 1:1 với bản dịch bên phải.</p>
    `;
  } else {
    leftCard.innerHTML = `
      <div class="pdf-restore-icon">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <polyline points="14 2 14 8 20 8" />
          <path d="M12 18v-6" />
          <path d="m9 15 3-3 3 3" />
        </svg>
      </div>
      <h4>Khôi phục file PDF gốc cho tài liệu này</h4>
      <p>Bản dịch này được lưu từ phiên trước khi bật lưu trữ file PDF gốc lên đám mây. Chọn lại file <strong>${escapeHtml(doc.sourceMeta?.fileName || 'PDF gốc')}</strong> một lần để hiển thị nguyên bản bên trái và lưu vĩnh viễn lên MongoDB (không cần dịch lại).</p>
      <input type="file" id="reattachPdfInput" accept=".pdf" hidden />
      <button type="button" class="btn-primary" id="reattachPdfBtn">Chọn file PDF gốc để hiển thị nguyên bản</button>
    `;
    const btn = leftCard.querySelector('#reattachPdfBtn');
    const inp = leftCard.querySelector('#reattachPdfInput');
    btn?.addEventListener('click', () => inp?.click());
    inp?.addEventListener('change', (e) => {
      if (e.target.files?.[0]) attachOriginalPdfToExistingDoc(doc, e.target.files[0]);
      e.target.value = '';
    });
  }
  els.sourcePane.appendChild(leftCard);

  // RIGHT PANE: Immediately render the clean Publication-Grade A4 Paper Mirror Sheets!
  const pageList = buildFallbackPageMetaList(doc);
  const blocksByPage = new Map();
  for (const b of doc.blocks || []) {
    const p = b.pdfLayout?.page || 1;
    if (!blocksByPage.has(p)) blocksByPage.set(p, []);
    blocksByPage.get(p).push(b);
  }
  const pagesToDraw = pageList.length > 0 ? pageList : [{ pageNum: 1, runningHeader: '', runningFooterPage: 'Trang 1', isTwoCol: false }];

  for (const page of pagesToDraw) {
    const pageBlocks = (blocksByPage.get(page.pageNum) || []).filter((b) => !page.hiddenBlockIds || !page.hiddenBlockIds.has(b.id));
    const trgSheet = document.createElement('article');
    trgSheet.className = `paper-mirror-sheet ${fontCls}`;
    { const stack = getDocFontStack(doc); if (stack) trgSheet.style.fontFamily = stack; }
    trgSheet.style.maxWidth = `${maxWidthPx}px`;
    trgSheet.style.setProperty('--paper-scale', String(state.pdfZoom));
    trgSheet.dataset.pageNum = String(page.pageNum);

    if (page.headerStripUrl) {
      trgSheet.appendChild(makeOriginalStrip(page.headerStripUrl, 'header'));
    } else if (page.runningHeader) {
      const hdr = document.createElement('header');
      hdr.className = 'paper-running-header';
      hdr.innerHTML = `<span>${escapeHtml(page.runningHeader)}</span><span>Trang ${page.pageNum}/${pagesToDraw.length}</span>`;
      trgSheet.appendChild(hdr);
    }

    const sheetBody = document.createElement('div');
    trgSheet.appendChild(sheetBody);

    renderBlocksWithExactColumns(sheetBody, pageBlocks, page.isTwoCol, (block) => {
      if (block.type === 'figure' && !getBlockAsset(block).imageUrl) return null;
      const blkEl = document.createElement('div');
      blkEl.className = `paper-block ${block.edited ? 'is-edited' : ''}`;
      blkEl.dataset.blockId = block.id;
      blkEl.innerHTML = buildPaperBlockInnerHtml(block, state.glossary, true);
      return blkEl;
    });

    if (page.footerStripUrl) {
      trgSheet.appendChild(makeOriginalStrip(page.footerStripUrl, 'footer'));
    } else {
    const ftr = document.createElement('footer');
    ftr.className = 'paper-running-footer';
    const footerPageText = formatFooterPageLabel(
      page.runningFooterPage,
      doc.targetLang || 'vi',
      page.pageNum,
      pagesToDraw.length
    );
    ftr.innerHTML = `<span>${escapeHtml(page.runningFooterText || 'PPP Translate · Bản dịch chuẩn xuất bản')}</span><span>${escapeHtml(footerPageText)}</span>`;
    trgSheet.appendChild(ftr);
    }

    els.targetPane.appendChild(trgSheet);
  }
}

/** Running header/footer: the untouched crop of the original page (never translated). */
function makeOriginalStrip(url, kind) {
  const d = document.createElement(kind === 'header' ? 'header' : 'footer');
  d.className = `paper-original-strip paper-original-${kind}`;
  d.style.cssText = kind === 'header'
    ? 'margin:calc(-1 * var(--pad-t, 40px)) calc(-1 * var(--pad-x, 48px)) 14px;padding:0;line-height:0;'
    : 'margin:auto calc(-1 * var(--pad-x, 48px)) calc(-1 * var(--pad-b, 54px));padding:16px 0 0;line-height:0;';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = url;
  img.alt = '';
  img.style.cssText = 'width:100%;display:block;';
  d.appendChild(img);
  return d;
}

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

  const maxWidthPx = Math.round(780 * state.pdfZoom);
  const fontCls = getPaperMirrorFontClass(doc);
  warmFigureCache(doc);

  for (const page of visualPages) {
    const pageBlocks = (blocksByPage.get(page.pageNum) || []).filter((b) => !page.hiddenBlockIds || !page.hiddenBlockIds.has(b.id));

    // LEFT: Original PDF visual sheet + transparent interactive hitboxes
    const srcSheet = document.createElement('div');
    srcSheet.className = 'pdf-page-sheet';
    srcSheet.style.maxWidth = `${maxWidthPx}px`;
    srcSheet.style.aspectRatio = `${page.width} / ${page.height}`;

    const srcImg = document.createElement('img');
    srcImg.className = 'pdf-page-bg';
    srcImg.loading = page.pageNum <= 2 ? 'eager' : 'lazy';
    srcImg.decoding = 'async';
    srcImg.src = page.imageUrl;
    srcImg.alt = `Trang gốc ${page.pageNum}`;
    srcSheet.appendChild(srcImg);

    const srcBadge = document.createElement('span');
    srcBadge.className = 'pdf-page-badge';
    srcBadge.textContent = `Bản gốc · Trang ${page.pageNum} / ${visualPages.length}`;
    srcSheet.appendChild(srcBadge);

    // RIGHT: Publication-Grade Reflowable A4 Paper Mirror Sheet (1:1 page-locked height, 100% uniform, zero clip)
    const trgSheet = document.createElement('article');
    trgSheet.className = `paper-mirror-sheet is-page-locked ${fontCls}`;
    { const stack = getDocFontStack(doc); if (stack) trgSheet.style.fontFamily = stack; }
    trgSheet.style.maxWidth = `${maxWidthPx}px`;
    trgSheet.style.aspectRatio = `${page.width} / ${page.height}`;
    trgSheet.style.setProperty('--paper-scale', String(state.pdfZoom));
    trgSheet.dataset.pageNum = String(page.pageNum);

    const sheetInner = document.createElement('div');
    sheetInner.className = 'paper-sheet-inner';
    trgSheet.appendChild(sheetInner);

    if (page.headerStripUrl) {
      sheetInner.appendChild(makeOriginalStrip(page.headerStripUrl, 'header'));
    } else if (page.runningHeader) {
      const hdr = document.createElement('header');
      hdr.className = 'paper-running-header';
      hdr.innerHTML = `<span>${escapeHtml(page.runningHeader)}</span><span>Trang ${page.pageNum}/${visualPages.length}</span>`;
      sheetInner.appendChild(hdr);
    }

    const sheetBody = document.createElement('div');
    sheetInner.appendChild(sheetBody);

    renderBlocksWithExactColumns(sheetBody, pageBlocks, page.isTwoCol, (block) => {
      const l = block.pdfLayout;

      // Left PDF transparent hover hit-box (a page read by OCR has no positions to point at)
      if (l && l.wPct > 0 && l.hPct > 0 && !block.ocrRecovered && !block.isPageScan) {
        const srcBox = document.createElement('div');
        srcBox.className = 'pdf-source-box';
        srcBox.dataset.blockId = block.id;
        srcBox.title = 'Di chuột để đối chiếu vị trí bản dịch · Nhấp để cuộn tới';
        srcBox.style.left = `${l.xPct}%`;
        srcBox.style.top = `${l.yPct}%`;
        srcBox.style.width = `${l.wPct}%`;
        srcBox.style.height = `${l.hPct}%`;
        srcBox.addEventListener('mouseenter', () => highlightPdfPair(block.id, true));
        srcBox.addEventListener('mouseleave', () => highlightPdfPair(block.id, false));
        srcBox.addEventListener('click', () => {
          const trgEl = els.targetPane.querySelector(`.paper-block[data-block-id="${block.id}"]`);
          if (trgEl) trgEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        srcSheet.appendChild(srcBox);
      }

      // Skip empty figures (e.g. if session reloaded without image cache)
      if (block.type === 'figure' && !getBlockAsset(block).imageUrl) return null;

      // Right reflowable semantic block
      const isEditableType =
        block.type !== 'figure' &&
        block.type !== 'masthead' &&
        block.type !== 'table' &&
        block.type !== 'math';

      const blkEl = document.createElement('div');
      blkEl.className = `paper-block ${block.edited ? 'is-edited' : ''} ${state.editingBlockId === block.id ? 'is-editing' : ''}`;
      blkEl.dataset.blockId = block.id;

      if (isEditableType && state.editingBlockId === block.id) {
        trgSheet.classList.add('is-editing-sheet');
        const textVal = String(block.translated || block.source || '');
        const ta = document.createElement('textarea');
        ta.className = 'paper-inline-editor';
        ta.value = textVal;
        blkEl.appendChild(ta);

        const hint = document.createElement('div');
        hint.className = 'paper-inline-hint';
        hint.innerHTML = `<span>Ctrl+Enter để lưu · Esc để hủy</span>`;
        blkEl.appendChild(hint);

        setTimeout(() => {
          ta.focus();
          ta.style.height = `${Math.max(78, ta.scrollHeight + 4)}px`;
        }, 0);

        const finishEdit = async (commit) => {
          if (commit) {
            const v = ta.value.trim();
            if (v && v !== block.translated) {
              block.translated = v;
              block.edited = true;
              await persistActiveDocument();
              showToast('Đã lưu chỉnh sửa bản dịch');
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
        blkEl.innerHTML = buildPaperBlockInnerHtml(block, state.glossary, true);
        if (isEditableType) {
          blkEl.title = 'Nhấp đúp để chỉnh sửa trực tiếp · Bôi đen từ để tra cứu thuật ngữ';
          blkEl.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            if (!state.aiBlockOriginals.has(block.id)) {
              state.aiBlockOriginals.set(block.id, block.translated);
            }
            state.editingBlockId = block.id;
            renderWorkspacePanes();
          });
        }
        blkEl.addEventListener('mouseenter', () => highlightPdfPair(block.id, true));
        blkEl.addEventListener('mouseleave', () => highlightPdfPair(block.id, false));
      }

      return blkEl;
    });

    if (page.footerStripUrl) {
      sheetInner.appendChild(makeOriginalStrip(page.footerStripUrl, 'footer'));
    } else {
    const ftr = document.createElement('footer');
    ftr.className = 'paper-running-footer';
    const footerPageText = formatFooterPageLabel(
      page.runningFooterPage,
      doc.targetLang || 'vi',
      page.pageNum,
      visualPages.length
    );
    ftr.innerHTML = `<span>${escapeHtml(page.runningFooterText || 'PPP Translate · Bản dịch chuẩn xuất bản')}</span><span>${escapeHtml(footerPageText)}</span>`;
    sheetInner.appendChild(ftr);
    }

    els.sourcePane.appendChild(srcSheet);
    els.targetPane.appendChild(trgSheet);
  }

  scheduleFitPaperSheets();
  // Windowed RAM guard for long PDFs (10–150+ pages on mobile/iPad/desktop)
  attachWindowedPdfImageManager(els.sourcePane);
}

let paperSheetObserver = null;
let paperSheetResizeBound = false;

/**
 * Fits a single page-locked .paper-mirror-sheet strictly inside its exact original PDF page height
 * using smooth typographic binary-search (--page-fit-scale 1.0 -> 0.70) + gentle uniform scale fallback.
 */
function fitPaperSheetToPage(sheet) {
  if (!sheet || !sheet.isConnected || sheet.classList.contains('is-editing-sheet')) return;
  const inner = sheet.querySelector(':scope > .paper-sheet-inner');
  if (!inner) return;
  if (window.innerWidth <= 720) {
    sheet.style.removeProperty('--page-fit-scale');
    inner.style.transform = '';
    inner.style.width = '';
    return;
  }

  // Reset to natural 100% scale before measuring
  inner.style.transform = '';
  inner.style.width = '';
  sheet.style.setProperty('--page-fit-scale', '1');
  sheet.classList.remove('is-tight');
  sheet.style.removeProperty('--page-fit-lh');
  // pictures keep the size they have on the original page (share of the page width), capped by the column
  const sheetW = sheet.clientWidth;
  if (sheetW > 0) {
    sheet.querySelectorAll('.paper-block.is-float[data-w-pct]').forEach((el) => {
      el.style.setProperty('--float-w', `${((Number(el.dataset.wPct) / 100) * sheetW).toFixed(1)}px`);
    });
    sheet.querySelectorAll('img.paper-figure-img[data-w-pct]').forEach((img) => {
      img.style.setProperty('--fig-w', `${((Number(img.dataset.wPct) / 100) * sheetW).toFixed(1)}px`);
    });
  }
  sheet.style.removeProperty('--page-fit-fig');

  const sheetH = sheet.clientHeight;
  if (!sheetH || sheetH < 120) return;

  const availAt = () => {
    const cur = getComputedStyle(sheet);
    const padV = (parseFloat(cur.paddingTop) || 0) + (parseFloat(cur.paddingBottom) || 0);
    return Math.max(80, sheet.clientHeight - padV);
  };

  if (inner.scrollHeight <= availAt() + 1) {
    sheet.dataset.fittedScale = '1';
    return;
  }

  // Stage 0: close the line spacing first (keeps the type size readable): factor 1 -> 0.76 on the 1.62 line height
  sheet.classList.add('is-tight');
  const LH_MIN = 0.76;
  sheet.style.setProperty('--page-fit-lh', String(LH_MIN));
  if (inner.scrollHeight <= availAt() + 1) {
    let a = LH_MIN;
    let z = 1;
    let bestLh = LH_MIN;
    for (let i = 0; i < 6; i++) {
      const mid = (a + z) / 2;
      sheet.style.setProperty('--page-fit-lh', mid.toFixed(3));
      if (inner.scrollHeight <= availAt() + 1) {
        bestLh = mid;
        a = mid;
      } else {
        z = mid;
      }
    }
    // 'a' climbs toward the loosest spacing that still fits
    sheet.style.setProperty('--page-fit-lh', bestLh.toFixed(3));
    sheet.dataset.fittedScale = '1';
    return;
  }
  // Stage 0b: pictures a little smaller (a figure loses less than the text does when the type shrinks)
  const FIG_MIN = 0.82;
  sheet.style.setProperty('--page-fit-fig', String(FIG_MIN));
  if (inner.scrollHeight <= availAt() + 1) {
    let a = FIG_MIN;
    let z = 1;
    let bestFig = FIG_MIN;
    for (let i = 0; i < 5; i++) {
      const mid = (a + z) / 2;
      sheet.style.setProperty('--page-fit-fig', mid.toFixed(3));
      if (inner.scrollHeight <= availAt() + 1) {
        bestFig = mid;
        a = mid;
      } else {
        z = mid;
      }
    }
    sheet.style.setProperty('--page-fit-fig', bestFig.toFixed(3));
    sheet.dataset.fittedScale = '1';
    return;
  }

  // Stage 1: Binary-search clean typographic scale (font-size, line-height, padding, gaps, figure height)
  let lo = 0.70;
  let hi = 1.0;
  let best = lo;
  for (let i = 0; i < 7; i++) {
    const mid = (lo + hi) / 2;
    sheet.style.setProperty('--page-fit-scale', mid.toFixed(3));
    if (inner.scrollHeight <= availAt() + 1) {
      best = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  sheet.style.setProperty('--page-fit-scale', best.toFixed(3));

  // Stage 2: Safety net for exceptionally dense pages — uniform scale so ZERO content ever clips or spills
  const finalAvail = availAt();
  if (inner.scrollHeight > finalAvail + 2) {
    // Widening the box to 100/ratio % re-wraps the text into fewer lines, so the first ratio under-fills the page: search the largest ratio that really fits
    const applyRatio = (r) => {
      inner.style.transform = `scale(${r.toFixed(4)})`;
      inner.style.width = `${(100 / r).toFixed(3)}%`;
    };
    let rlo = 0.58;
    let rhi = 1;
    let rbest = rlo;
    for (let i = 0; i < 8; i++) {
      const mid = (rlo + rhi) / 2;
      applyRatio(mid);
      if (inner.scrollHeight * mid <= finalAvail - 8) {
        rbest = mid;
        rlo = mid;
      } else {
        rhi = mid;
      }
    }
    applyRatio(rbest);
  }
  sheet.dataset.fittedScale = best.toFixed(3);
}

function scheduleFitPaperSheets() {
  if (paperSheetObserver) {
    paperSheetObserver.disconnect();
    paperSheetObserver = null;
  }
  const sheets = Array.from(els.targetPane.querySelectorAll('.paper-mirror-sheet.is-page-locked'));
  if (!sheets.length) return;

  if (!paperSheetResizeBound) {
    paperSheetResizeBound = true;
    let rTimer = 0;
    window.addEventListener('resize', () => {
      clearTimeout(rTimer);
      rTimer = setTimeout(() => {
        els.targetPane.querySelectorAll('.paper-mirror-sheet.is-page-locked').forEach((s) => fitPaperSheetToPage(s));
      }, 140);
    });
  }

  const fitImmediate = () => {
    sheets.slice(0, 3).forEach((s) => fitPaperSheetToPage(s));
  };
  requestAnimationFrame(() => {
    fitImmediate();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        sheets.slice(0, 3).forEach((s) => fitPaperSheetToPage(s));
      });
    }
  });

  if (typeof IntersectionObserver !== 'undefined') {
    paperSheetObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            fitPaperSheetToPage(entry.target);
          }
        }
      },
      { root: els.targetPane, rootMargin: '900px 0px' }
    );
    for (const s of sheets) {
      paperSheetObserver.observe(s);
      s.querySelectorAll('img').forEach((img) => {
        if (!img.complete) {
          img.addEventListener('load', () => fitPaperSheetToPage(s), { once: true });
        }
      });
    }
  } else {
    sheets.forEach((s) => fitPaperSheetToPage(s));
  }
}

function highlightPdfPair(blockId, active) {
  document
    .querySelectorAll(
      `.pdf-source-box[data-block-id="${blockId}"], .paper-block[data-block-id="${blockId}"]`
    )
    .forEach((el) => el.classList.toggle('paired-hover', active));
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

    // Exact Page-Anchored 1:1 Sync Scroll in Visual PDF Mode: Page k Left <-> Page k Right
    if (driver.classList.contains('pdf-visual-mode') && follower.classList.contains('pdf-visual-mode')) {
      const driverSheets = driver.querySelectorAll('.pdf-page-sheet, .paper-mirror-sheet');
      const followerSheets = follower.querySelectorAll('.pdf-page-sheet, .paper-mirror-sheet');
      if (driverSheets.length > 0 && driverSheets.length === followerSheets.length) {
        const scrollTop = driver.scrollTop;
        let idx = 0;
        for (let i = 0; i < driverSheets.length; i++) {
          if (driverSheets[i].offsetTop <= scrollTop + 24) idx = i;
          else break;
        }
        const dSheet = driverSheets[idx];
        const fSheet = followerSheets[idx];
        const dNextTop = idx + 1 < driverSheets.length ? driverSheets[idx + 1].offsetTop : driver.scrollHeight;
        const fNextTop = idx + 1 < followerSheets.length ? followerSheets[idx + 1].offsetTop : follower.scrollHeight;
        const dSpan = Math.max(1, dNextTop - dSheet.offsetTop);
        const fSpan = Math.max(1, fNextTop - fSheet.offsetTop);
        const frac = Math.max(0, Math.min(1, (scrollTop - dSheet.offsetTop) / dSpan));
        follower.scrollTop = fSheet.offsetTop + frac * fSpan;
        releaseTimer = setTimeout(() => {
          activeScrollDriver = null;
        }, 65);
        return;
      }
    }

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
  });
}

/* ==========================================================================
   GLOSSARY MANAGER & CONTEXTUAL TERM LOOKUP POPOVER
   ========================================================================== */
function renderGlossary() {
  if (els.glossaryCountBadge) els.glossaryCountBadge.textContent = String(state.glossary.length || 0);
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
          <span>${escapeHtml(getDomainLabel(item.domain || 'general'))}</span>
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
    els.popoverWiki.classList.add('hidden');
    els.popoverWiki.innerHTML = '';
    els.popoverDict.classList.add('hidden');
    els.popoverDict.innerHTML = '';

    els.selectionPopover.classList.remove('hidden');
    els.selectionPopover.style.left = `${left}px`;
    els.selectionPopover.style.top = `${Math.max(14, top - 165)}px`;

    const reposition = () => {
      const popH = els.selectionPopover.offsetHeight;
      els.selectionPopover.style.top = `${rect.top - popH - 12 > 14 ? rect.top - popH - 12 : rect.bottom + 12}px`;
    };
    // Wikipedia / Wiktionary in parallel: a real encyclopedia entry (and the article's title in the other language) next to the AI explanation
    {
      const inTarget = Boolean(e.target.closest && e.target.closest('#targetPane'));
      const docSl = state.activeDoc?.sourceLang && state.activeDoc.sourceLang !== 'auto' ? state.activeDoc.sourceLang : 'en';
      const docTl = state.activeDoc?.targetLang || els.targetLangSelect?.value || 'vi';
      const [lookLang, otherLang] = inTarget ? [docTl, docSl] : [docSl, docTl];
      const phrase = text;
      // a single word also gets a dictionary entry: IPA + audio, definitions, synonyms, translations (Wiktionary data)
      lookupWord(phrase, lookLang, otherLang, { remote: api.remoteLookup })
        .then((d) => {
          if (!d || state.selectedPhrase !== phrase || els.selectionPopover.classList.contains('hidden')) return;
          const clip2 = (t, n) => (t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t);
          const dictSrcLabel =
            d.source === 'kaikki' ? 'Kaikki · Atlas ↗'
              : d.source === 'atlas-dict' || d.source === 'skypediacode' ? 'Kho từ điển Atlas ↗'
                : 'Wiktionary ↗';
          els.popoverDict.innerHTML =
            `<div class="popover-dict-head"><span>Từ điển · ${escapeHtml(d.lang.toUpperCase())}</span>` +
            (d.ipa ? `<span class="popover-ipa">${escapeHtml(d.ipa)}</span>` : '') +
            (d.audio ? `<button type="button" class="popover-audio" id="popoverAudioBtn" title="Nghe phát âm" aria-label="Nghe phát âm">🔊</button>` : '') +
            `</div>` +
            d.entries
              .map((e) => `<div class="popover-dict-pos"><em>${escapeHtml(e.pos)}</em> ${escapeHtml(e.defs.map((x) => clip2(x, 140)).join('; '))}</div>`)
              .join('') +
            (d.entries[0]?.example ? `<div class="popover-dict-ex">“${escapeHtml(clip2(d.entries[0].example, 140))}”</div>` : '') +
            (!d.entries[0]?.example && d.examples?.length ? d.examples.map((x) => `<div class="popover-dict-ex">“${escapeHtml(clip2(x.text, 140))}”<br><span class="popover-dict-extr">${escapeHtml(clip2(x.translation, 140))}</span></div>`).join('') : '') +
            (d.translations.length ? `<div class="popover-dict-tr">→ ${escapeHtml(d.translations.join(', '))}</div>` : '') +
            (d.synonyms.length ? `<div class="popover-dict-syn">≈ ${escapeHtml(d.synonyms.join(', '))}</div>` : '') +
            `<a class="popover-dict-src" href="${escapeHtml(d.url)}" target="_blank" rel="noopener noreferrer">${dictSrcLabel}</a>`;
          els.popoverDict.classList.remove('hidden');
          const ab = $('popoverAudioBtn');
          if (ab) ab.addEventListener('click', () => { try { new Audio(d.audio).play(); } catch { /* audio blocked */ } });
          reposition();
        })
        .catch(() => {});
      lookupTerm(phrase, lookLang, otherLang, { remote: api.remoteLookup })
        .then((w) => {
          if (!w || state.selectedPhrase !== phrase || els.selectionPopover.classList.contains('hidden')) return;
          const clip = (t, n) => (t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t);
          const srcName = w.source === 'wikidata' ? `Wikidata${w.qid ? ' · ' + w.qid : ''}` : w.source === 'wiktionary' ? 'Wiktionary' : 'Wikipedia';
          els.popoverWiki.innerHTML =
            `<div class="popover-wiki-head"><span>${srcName} · ${escapeHtml(w.lang.toUpperCase())}</span><a href="${escapeHtml(w.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(w.title)} ↗</a></div>` +
            `<p>${escapeHtml(clip(w.extract, 260))}</p>` +
            (w.targetTitle
              ? `<div class="popover-wiki-tr">${escapeHtml(w.targetLang.toUpperCase())}: <a href="${escapeHtml(w.targetUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(w.targetTitle)}</a>` +
                (!inTarget ? ` <button type="button" class="btn-outline btn-xs" id="popoverWikiPin">Ghim "${escapeHtml(w.targetTitle)}"</button>` : '') +
                `</div>`
              : '');
          els.popoverWiki.classList.remove('hidden');
          const pin = $('popoverWikiPin');
          if (pin) {
            pin.addEventListener('click', async () => {
              const entry = await api.addGlossaryTerm({
                source: phrase,
                mode: 'fixed',
                target: w.targetTitle.replace(/\s*\([^)]*\)\s*$/, ''),
                domain: state.activeDoc?.domain || els.domainSelect.value
              });
              upsertLocalGlossary(entry);
              els.selectionPopover.classList.add('hidden');
              renderGlossary();
              renderWorkspacePanes();
              showToast(`Đã ghim "${entry.source}" → "${entry.target}" (theo Wikipedia)`);
            });
          }
          reposition();
        })
        .catch(() => {});
    }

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
    } catch (err) {
      els.popoverDefinition.textContent = err?.status === 429 ? err.message : 'Không thể tra cứu thuật ngữ lúc này.';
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
  if (!requireAuth('xem Tóm tắt nhanh AI')) return;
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
/** Background: keep the term popover (dictionary + Wikipedia) usable offline for the open document. */
const prefetchedDocs = new Set();
let prefetchTimer = null;
function schedulePrefetch(doc) {
  try {
    if (!doc || !Array.isArray(doc.blocks) || !doc.blocks.length) return;
    if (typeof navigator !== 'undefined' && (navigator.onLine === false || navigator.connection?.saveData)) return;
    const key = `${doc.id}:${doc.blocks.length}:${doc.sourceLang}:${doc.targetLang}`;
    if (prefetchedDocs.has(key)) return;
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      prefetchedDocs.add(key);
      const id = doc.id;
      prefetchLookups(doc, { remote: api.remoteLookup, isCancelled: () => state.activeDoc?.id !== id }).catch(() => {});
    }, 6000);
  } catch {
    /* prefetch is optional */
  }
}

/** Saves the open document. Returns false (and says why) when the server did not store it. */
async function persistActiveDocument() {
  if (!state.activeDoc || !isDocumentBodyLoaded(state.activeDoc)) return false;
  // chosen here so the original PDF / DOCX stay attached even when the cloud refuses to store the document
  if (!state.activeDoc.id) state.activeDoc.id = newDocumentId();
  setSaveStatus('saving');
  try {
    const saved = await api.saveDocument(state.activeDoc);
    saved.blocksLoaded = true;
    state.activeDoc = saved;
    const idx = state.documents.findIndex((d) => d.id === saved.id);
    if (idx >= 0) state.documents[idx] = saved;
    else state.documents.unshift(saved);
    renderFolders();
    renderHistory();
    setSaveStatus('saved');
    schedulePrefetch(saved);
    schedulePdfPrewarm(2500);
    return true;
  } catch (err) {
    schedulePdfPrewarm(2500);
    setSaveStatus('error');
    if (isStorageError(err)) showToast(err.message, 10000);
    return false;
  }
}

/** Gemini Vision pass: equation pictures -> LaTeX, paragraphs with lost symbols -> text with inline math. Keeps the originals when unavailable. */
/**
 * extractPdfWithVisualLayout, but a file pdf.js cannot read (damaged trailer/xref) or finds no text in at all (and that is not a scan)
 * is rewritten by MuPDF on the server first and read again. The repaired bytes become the document's original (pdfData.pdfBytes).
 */
async function extractPdfRepairing(file, onProgress, opts) {
  const hasText = (d) => (d?.blocks || []).some((b) => (typeof b.source === 'string' ? b.source.trim() : b.source));
  const viaRepair = async (fallbackErr) => {
    const fixed = await api.repairPdf(await file.arrayBuffer());
    if (!fixed) {
      if (fallbackErr) throw fallbackErr;
      return null;
    }
    const d = await extractPdfWithVisualLayout(new File([fixed], file.name, { type: 'application/pdf' }), onProgress, opts);
    if (fallbackErr || hasText(d)) return d;
    return null;
  };
  let first;
  try {
    first = await extractPdfWithVisualLayout(file, onProgress, opts);
  } catch (err) {
    if (err?.code !== 'PDF_INVALID') throw err;
    return viaRepair(err);
  }
  if (hasText(first) || (first.sourceMeta?.scannedRatio || 0) >= 0.5) return first;
  return (await viaRepair(null)) || first;
}

async function repairMathBlocks(blocks, onProgress) {
  const needs = (b) => (b.type === 'figure' && b.isMathImage && !b.mathChecked) || (b.type !== 'figure' && b.glyphDamaged && !b.glyphChecked);
  if (!blocks.some(needs)) return blocks;
  if (onProgress) onProgress(0, 1, 0, blocks.length, 'Đang đọc công thức bằng Gemini Vision...');
  try {
    const patches = await repairMath(blocks, (b, kind) => (kind === 'glyph' ? getBlockAsset(b).glyphCrop : getBlockAsset(b).imageUrl), (items) => api.transcribeMath(items));
    if (!patches.size) return blocks;
    return blocks.map((b) => (patches.has(b.id) ? { ...b, ...patches.get(b.id) } : b));
  } catch (err) {
    if (err?.status === 401) throw err;
    return blocks;
  }
}

const SCAN_OCR_MAX_PAGES = 40;

/** Scanned PDF -> Gemini Vision reads every page (reading order) -> blocks -> normal translation. Returns the document to save. */
async function translateScannedPdf(file, pdfData) {
  const pages = pdfData.visualPages.slice(0, SCAN_OCR_MAX_PAGES);
  const skipped = pdfData.visualPages.length - pages.length;
  const ocrBlocks = async (_blocks, onProgress) => {
    const perPage = new Array(pages.length).fill(null);
    let done = 0;
    let failedPages = 0;
    let next = 0;
    const worker = async () => {
      while (next < pages.length) {
        const i = next++;
        let result = null;
        for (let attempt = 0; attempt < 2 && !result; attempt++) {
          try {
            result = await api.ocrPage(pages[i].imageUrl);
          } catch (err) {
            if (err?.status === 401 || err?.code === 'DAILY_LIMIT' || err?.code === 'OCR_DAILY_LIMIT' || err?.code === 'RUN_REQUIRED') throw err;
            if (attempt === 0) await new Promise((r) => setTimeout(r, 2500));
          }
        }
        if (!result) failedPages++;
        perPage[i] = result || [];
        done++;
        if (onProgress) onProgress(0, 1, 0, pages.length, `Đang đọc chữ trong ảnh quét bằng Gemini Vision (${done}/${pages.length} trang)...`);
      }
    };
    await Promise.all([worker(), worker()]);
    const out = [];
    perPage.forEach((items, pi) => {
      items.forEach((it, n) => {
        const type = it.type === 'table' ? 'paragraph' : it.type === 'caption' ? 'paragraph' : it.type;
        const prev = out[out.length - 1];
        // a paragraph that runs over the page break is one paragraph
        if (n === 0 && prev && prev.type === 'paragraph' && type === 'paragraph' && prev.pageIdx === pi - 1 && !/[.!?:;。」”)\]]\s*$/.test(prev.source) && /^[a-zà-ỹ]/.test(it.text)) {
          prev.source += ' ' + it.text;
          prev.pageIdx = pi;
          return;
        }
        out.push({ id: `ocr_${pi + 1}_${n}`, type: type === 'list' ? 'paragraph' : type, source: it.text, translated: '', edited: false, pageIdx: pi });
      });
    });
    out.forEach((b) => delete b.pageIdx);
    if (!out.length) {
      const e = new Error('Gemini không đọc được chữ nào trong file quét này. Hãy thử file rõ nét hơn hoặc dán văn bản trực tiếp.');
      e.code = 'SCANNED_PDF';
      throw e;
    }
    if (failedPages) showToast(`Có ${failedPages}/${pages.length} trang chưa đọc được chữ nên bị bỏ qua.`, 5000);
    return out;
  };
  const translated = await translateBlocksProgressively(
    [],
    {
      sourceLang: els.sourceLangSelect.value,
      targetLang: els.targetLangSelect.value,
      domain: els.domainSelect.value,
      tone: els.toneSelect.value,
      glossary: state.glossary,
      forceRetranslateFromSource: true,
      beforeTranslate: async (b, onProgress) => {
        const o = await ocrBlocks(b, onProgress);
        applyAutoLanguages(o);
        return o;
      }
    },
    (chunkIdx, totalChunks, doneBlocks, totalBlocks, customMsg) => {
      const pct = Math.min(96, Math.round(35 + (chunkIdx / Math.max(1, totalChunks)) * 60));
      setLoaderProgress(pct, customMsg || `Đang dịch phần ${chunkIdx}/${totalChunks} (${doneBlocks}/${totalBlocks} đoạn)...`);
    }
  );
  const firstTitle = translated.find((b) => b.type === 'title' || b.type === 'heading')?.source;
  return {
    title: (firstTitle || file.name.replace(/\.pdf$/i, '')).slice(0, 120),
    folderId: state.activeFolderId || 'all',
    sourceType: 'scan',
    sourceMeta: {
      fileName: file.name,
      pages: pdfData.sourceMeta.pages,
      layout: 'single-column',
      citationId: `PDF quét - OCR Gemini (${pages.length} trang${skipped ? `, bỏ ${skipped} trang cuối` : ''})`,
      scannedOcr: true
    },
    sourceLang: els.sourceLangSelect.value,
    targetLang: els.targetLangSelect.value,
    domain: els.domainSelect.value,
    tone: els.toneSelect.value,
    blocks: translated
  };
}

/**
 * A paragraph that runs from one column / page into the next is stored as two blocks (`joinNext`): translate the two as ONE paragraph
 * (a sentence cut in the middle translates badly), then hand each block its own part of the translation.
 */
function joinSplitParagraphs(blocks) {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const joined = new Map(); // head id -> tail block
  for (const b of blocks) {
    const tail = b.joinNext ? byId.get(b.joinNext) : null;
    if (tail && typeof b.source === 'string' && typeof tail.source === 'string' && !joined.has(b.id) && ![...joined.values()].includes(tail)) joined.set(b.id, tail);
  }
  if (!joined.size) return { blocks, expand: (x) => x };
  const tails = new Set(joined.values());
  const merged = blocks
    .filter((b) => !tails.has(b))
    .map((b) => {
      const t = joined.get(b.id);
      if (!t) return b;
      // keep a hyphenated word break ("trans-" + "lation") in one piece
      const src = /[A-Za-zÀ-ỹ]-$/.test(b.source) ? b.source.slice(0, -1) + t.source.trim() : `${b.source.trim()} ${t.source.trim()}`;
      return { ...b, source: src, translated: undefined, _lenA: b.source.trim().length, _lenB: t.source.trim().length };
    });
  const splitText = (text, lenA, lenB) => {
    const T = String(text || '');
    if (!T.trim()) return ['', ''];
    const target = (T.length * lenA) / Math.max(1, lenA + lenB);
    let best = -1;
    let bestD = Infinity;
    let strict = true; // a *italic* run may not be cut - unless that leaves no cut at all (an unclosed * made every position "inside" and the tail was left untranslated)
    // Chinese / Japanese / Thai have no spaces between words: cut between any two characters that are not inside a Latin word, number or [n] citation
    const noSpaces = (T.match(/ /g) || []).length < T.length / 30;
    const WORDCH = /[A-Za-z0-9\[\]+#.\-–_/%]/;
    for (let pass = 0; pass < 2 && best < 0; pass++) {
    strict = pass === 0;
    for (let i = 1; i < T.length - 1; i++) {
      if (noSpaces) {
        if (WORDCH.test(T[i - 1]) && WORDCH.test(T[i])) continue;
        if (/[，。；：！？、）」』》”’,.;:!?)]/.test(T[i])) continue; // closing punctuation never starts a part
      } else if (T[i] !== ' ') continue;
      // never cut inside a protected ⟦…⟧ token or a **bold** / *italic* run
      const before = T.slice(0, i);
      if ((before.match(/⟦/g) || []).length !== (before.match(/⟧/g) || []).length) continue;
      if (strict && (before.match(/\*/g) || []).length % 2) continue;
      const d = Math.abs(i - target) - (/[.!?;:,，。；：！？、]$/.test(before) ? 6 : 0);
      if (d < bestD) { bestD = d; best = i; }
    }
    }
    if (best < 0) return [T, ''];
    let pa = T.slice(0, best).trim();
    let pb = (noSpaces ? T.slice(best) : T.slice(best + 1)).trim();
    if ((pa.match(/\*/g) || []).length % 2) { pa += '*'; pb = '*' + pb; } // cut inside an italic run: close it here, reopen it there
    return [pa, pb];
  };
  const expand = (arr) => {
    const out = [];
    const reorder = (list) => inOriginalOrder(blocks, list);
    for (const b of arr) {
      if (!b || !joined.has(b.id)) {
        out.push(b);
        continue;
      }
      const tail = joined.get(b.id);
      const { _lenA, _lenB, ...head } = b;
      const done = typeof b.translated === 'string' && b.translated.trim() && b.translated !== b.source;
      if (!done) {
        const source = blocks.find((x) => x.id === b.id).source;
        if (b.kept) out.push({ ...head, source, translated: source }, { ...tail, translated: tail.source, edited: false, translatedBy: b.translatedBy, kept: true }); // both halves as printed
        else out.push({ ...head, source }, tail);
        continue;
      }
      const [pa, pb] = splitText(b.translated, _lenA || 1, _lenB || 1);
      const orig = blocks.find((x) => x.id === b.id);
      out.push({ ...head, source: orig.source, translated: pa }, { ...tail, translated: pb, edited: false, translatedBy: b.translatedBy, kept: undefined });
    }
    return reorder(out);
  };
  return { blocks: merged, expand };
}

/**
 * Translates any paper (PDF, DOCX, TeX, Markdown, TXT, Paste) in large requests, skips figures and tables, retries what
 * came back untranslated, and finishes the rest with the browser's own translator.
 */
async function translateBlocksProgressively(blocks, options, onProgress = null) {
  const { blocks: merged, expand } = joinSplitParagraphs(blocks);
  if (merged === blocks) return translateBlocksCore(blocks, options, onProgress);
  const userChunk = options && typeof options.onChunkUpdate === 'function' ? options.onChunkUpdate : null;
  const opts = { ...options, ...(userChunk ? { onChunkUpdate: (arr, done, total) => userChunk(expand(arr), done, total) } : {}) };
  const res = await translateBlocksCore(merged, opts, onProgress);
  return expand(res);
}

/** What the whole paper is about, sent with every request: a chunk from the middle is otherwise translated blind. */
function documentContext(blocks) {
  const text = (b) => (typeof b?.source === 'string' ? b.source.replace(/\*+/g, '').replace(/\s+/g, ' ').trim() : '');
  const title = pickArticleTitle(blocks).slice(0, 200);
  const at = blocks.findIndex((b) => /^(abstract|summary|tóm tắt|résumé|resumen|resumo|摘要)/i.test(text(b)));
  // without that word: the first long paragraph that is not the list of authors (raised numbers) or their affiliations
  const near = at >= 0 ? blocks.slice(at, at + 4) : blocks.slice(0, 40).filter((b) => b.type === 'paragraph' && !/[¹²³⁴-⁹]/.test(text(b)));
  const abstract = (near.map(text).find((s) => s.length >= 200) || '').slice(0, 700);
  return title || abstract ? { title, abstract } : undefined;
}

async function canTranslateOnDevice(blocks, { sourceLang, targetLang }) {
  if (!deviceTranslatorSupported() || sourceLang === targetLang) return false;
  const sl = sourceLang && sourceLang !== 'auto' ? sourceLang : detectLanguageFromBlocks(blocks) || (targetLang === 'vi' ? 'en' : 'vi');
  return (await deviceAvailability(sl, targetLang)) !== 'unavailable';
}

/** A whole job through the browser's translator (tables too), keeping what the translation memory already has. */
async function translateOnDeviceOnly(blocks, options, tmHits, onProgress) {
  const { onChunkUpdate, ...deviceOptions } = options;
  const todo = blocks.filter((b) => !tmHits.has(b.id));
  const done = await translateBlocksOnDevice(todo, {
    ...deviceOptions,
    documentBlocks: blocks,
    onProgress: (n, total) => onProgress?.(n, total, n, total, `Đang dịch ${n}/${total} đoạn bằng bộ dịch miễn phí ngay trên máy...`)
  });
  const byId = new Map(done.map((b) => [b.id, b]));
  const out = blocks.map((b) => {
    const t = byId.get(b.id) || b;
    if (isClientSkippedBlock(t, options.targetLang)) return { ...t, translated: t.source };
    if (tmHits.has(b.id)) return { ...b, translated: tmHits.get(b.id), edited: false, translatedBy: undefined, kept: undefined };
    return t;
  });
  return translateTablesOnDevice(out, deviceOptions);
}

/**
 * Pages that are only pictures (scans, fonts that map to nonsense) are read by OCR here, once there is a run to charge them
 * to. `pageImages` (page number -> picture) is for a document whose pictures are not in the asset cache yet.
 */
async function readScannedPages(blocks, pageImages, onProgress) {
  if (!blocks.some((b) => b.isPageScan)) return blocks;
  const result = await readScanPages(blocks, {
    imageOf: (b) => pageImages?.get(b.pdfLayout.page) || getBlockAsset(b).imageUrl,
    ocrPage: (url) => api.ocrPage(url),
    toBlocks: (items, page, scan) => buildBlocksFromPageOcr(items, page, scan.id.replace(/-p\d+-bscan$/, '')),
    onProgress: (n, total) => onProgress?.(0, 1, 0, blocks.length, `Đang đọc chữ trong ảnh quét bằng Gemini Vision (${n}/${total} trang)...`)
  });
  if (result.unread) showToast(`Có ${result.unread} trang ảnh quét chưa đọc được chữ, được giữ nguyên hình trong bản dịch.`, 8000);
  return result.blocks;
}

const pageImagesOf = (visualPages) => new Map((visualPages || []).map((v) => [v.pageNum, v.imageUrl]));

async function translateBlocksCore(blocks, options, onProgress = null) {
  // Always honor the Reflection (Andrew Ng 3-step self-critique) toggle unless explicitly overridden
  options = { reflection: Boolean(els.reflectionToggle?.checked), ...options };
  const signal = options.signal || null;
  const onChunkUpdate = typeof options.onChunkUpdate === 'function' ? options.onChunkUpdate : null;

  const isAborted = () => Boolean(signal && signal.aborted);

  // Translation Memory (TM): lookup exact cached segments BEFORE calling cloud API!
  let tmHits = new Map();
  let tmHitCount = 0;
  if (blocks.length > 0 && options.sourceLang !== options.targetLang && !options.skipTm) {
    try {
      const tm = await lookupTmBlocks(blocks, options);
      tmHits = tm.hits;
      tmHitCount = tm.hitCount;
    } catch {
      // TM is optional
    }
  }

  // If 100% of translatable prose blocks hit Translation Memory (and no OCR/beforeTranslate hook), skip consuming cloud quota!
  const needsRemoteProse = blocks.some(
    (b) => !isClientSkippedBlock(b, options.targetLang) && typeof b.source === 'string' && b.source.trim() && !tmHits.has(b.id)
  );
  const needsRemoteMedia = blocks.some(
    (b) => b.type === 'table' || b.isPageScan || (b.type === 'figure' && (b.mathTex || b.figTexts || !b.figOcr))
  );
  if (tmHitCount > 0 && !needsRemoteProse && !needsRemoteMedia && !options.beforeTranslate) {
    if (onProgress) onProgress(1, 1, blocks.length, blocks.length, `Khớp Bộ nhớ dịch (TM) 100% (${tmHitCount} đoạn · 0ms, 0 tốn lượt dịch)!`);
    return blocks.map((b) => {
      if (isClientSkippedBlock(b, options.targetLang)) return { ...b, translated: b.source };
      return tmHits.has(b.id) ? { ...b, translated: tmHits.get(b.id), edited: false, translatedBy: undefined } : b;
    });
  }

  // Daily limit per account (5 translation runs/day): consumed once per translation job; throws a clear 429 message when exhausted
  let quota;
  try {
    quota = await api.beginTranslationRun();
  } catch (err) {
    // out of runs for today: the browser's own translator costs nothing, so the paper is still translated
    if (err?.code !== 'DAILY_LIMIT' || options.beforeTranslate || !(await canTranslateOnDevice(blocks, options))) throw err;
    showToast(`${err.message} Tài liệu được dịch miễn phí ngay trên máy (0 lượt).`, 7000);
    return translateOnDeviceOnly(blocks, options, tmHits, onProgress);
  }
  showToast(
    `Lượt dịch hôm nay: ${quota.used}/${quota.limit} (còn ${quota.remaining})${options.reflection ? ' · Soát lại bằng AI' : ''}${tmHitCount ? ` · Bộ nhớ dịch khớp ${tmHitCount} đoạn` : ''}`,
    4000
  );
  options = { docContext: documentContext(blocks), ...options };
  // big requests: the free Gemini tier counts requests, not words, so a paper should cost a handful of them
  const MAX_BLOCKS_PER_REQ = 40;
  const MAX_CHARS_PER_REQ = 12000;
  // Scanned pages first, then equations and damaged paragraphs are re-read from their pictures, so the text below is translated from the repaired source
  blocks = await readScannedPages(blocks, options.pageImages, onProgress);
  blocks = await repairMathBlocks(blocks, onProgress);
  if (options.beforeTranslate) {
    blocks = await options.beforeTranslate(blocks, onProgress);
    // the hook may have detected the language of the recognised text
    options = { ...options, sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value };
  }
  const total = blocks.length;

  // Apply TM hits up front so they render immediately during streaming and are skipped from Gemini chunks
  const workingBlocks = blocks.map((b) =>
    tmHits.has(b.id) ? { ...b, translated: tmHits.get(b.id), edited: false, translatedBy: undefined, _tmHit: true } : b
  );
  if (tmHitCount > 0 && onChunkUpdate) {
    onChunkUpdate(workingBlocks.map(({ _tmHit, ...rest }) => rest), tmHitCount, total);
  }

  // Build character-aware chunks ONLY for uncached blocks (preserving exact original indices)
  const chunks = [];
  let cur = [];
  let curChars = 0;
  for (let idx = 0; idx < workingBlocks.length; idx++) {
    const b = workingBlocks[idx];
    if (b._tmHit) continue;
    const len = typeof b.source === 'string' && !isClientSkippedBlock(b, options.targetLang) ? b.source.length : 60;
    if (cur.length > 0 && (cur.length >= MAX_BLOCKS_PER_REQ || curChars + len > MAX_CHARS_PER_REQ)) {
      chunks.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push({ idx, block: b });
    curChars += len;
  }
  if (cur.length > 0) chunks.push(cur);

  // Proper names get ONE fixed spelling for the whole document (the chunks below are translated in separate requests)
  if (options.sourceLang !== options.targetLang && chunks.length >= 2 && !isAborted()) {
    if (onProgress) onProgress(0, chunks.length, tmHitCount, total, 'Đang thống nhất cách viết tên riêng trong toàn bộ bài...');
    const names = await api.extractNames({ blocks, sourceLang: options.sourceLang, targetLang: options.targetLang });
    if (names.length) {
      const have = new Set((options.glossary || []).map((g) => String(g.source || '').toLowerCase()));
      options = { ...options, glossary: [...(options.glossary || []), ...names.filter((n) => !have.has(n.source.toLowerCase()))] };
    }
  }

  const totalChunks = chunks.length;
  const CONCURRENCY = Math.min(2, Math.max(1, totalChunks));
  let nextChunkIdx = 0;
  let completedChunks = 0;
  let completedBlocks = tmHitCount;
  let fatalError = null;
  let quotaExhausted = false;
  let rateLimitedUntil = 0;

  // Strip non-serializable callbacks/signal before sending JSON over /api/translate
  const { signal: _sig, onChunkUpdate: _cb, beforeTranslate: _bt, skipTm: _stm, ...apiOptions } = options;

  async function waitRateWindow() {
    const waitMs = rateLimitedUntil - Date.now();
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
  }

  async function translateChunkWorker() {
    while (!fatalError && !isAborted()) {
      const c = nextChunkIdx++;
      if (c >= totalChunks) break;
      const items = chunks[c];
      const slice = items.map((it) => it.block);
      let resolvedSlice = slice;

      if (!quotaExhausted && !isAborted()) {
        await waitRateWindow();
        if (isAborted()) break;
        try {
          const res = await api.translateBlocks({ blocks: slice, ...apiOptions });
          resolvedSlice = (res.blocks || slice).map(repairBlockCitations);
        } catch (err) {
          if (err?.status === 401) {
            fatalError = err;
            return;
          }
          if (err?.status === 429) {
            if (err?.code === 'DAILY_LIMIT' || err?.code === 'RUN_REQUIRED' || err?.code === 'VOLUME_LIMIT') {
              if (err.code === 'VOLUME_LIMIT' && !quotaExhausted) showToast(err.message, 9000);
              quotaExhausted = true;
            } else {
              rateLimitedUntil = Math.max(rateLimitedUntil, Date.now() + 2500);
              await waitRateWindow();
              if (!isAborted()) {
                try {
                  const retryRes = await api.translateBlocks({ blocks: slice, ...apiOptions });
                  resolvedSlice = retryRes.blocks || slice;
                } catch (retryErr) {
                  if (retryErr?.status === 401) {
                    fatalError = retryErr;
                    return;
                  }
                }
              }
            }
          } else if (!isAborted()) {
            await new Promise((r) => setTimeout(r, 900));
            try {
              const retryRes = await api.translateBlocks({ blocks: slice, ...apiOptions });
              resolvedSlice = retryRes.blocks || slice;
            } catch (retryErr) {
              if (retryErr?.status === 401) {
                fatalError = retryErr;
                return;
              }
            }
          }
        }
      }

      for (let j = 0; j < items.length; j++) {
        const origIdx = items[j].idx;
        const tb = resolvedSlice[j] || items[j].block;
        workingBlocks[origIdx] = isClientSkippedBlock(tb, apiOptions.targetLang) ? { ...tb, translated: tb.source } : tb;
      }

      completedChunks += 1;
      completedBlocks += items.length;
      if (onChunkUpdate && !isAborted()) {
        onChunkUpdate(workingBlocks.map(({ _tmHit, ...rest }) => rest), Math.min(completedBlocks, total), total);
      }
      if (onProgress) {
        onProgress(completedChunks, Math.max(1, totalChunks), Math.min(completedBlocks, total), total);
      }
    }
  }

  if (totalChunks > 0 && !isAborted()) {
    if (onProgress) {
      onProgress(
        0,
        totalChunks,
        tmHitCount,
        total,
        tmHitCount > 0
          ? `Bộ nhớ dịch khớp ${tmHitCount} đoạn · Đang dịch song song ${CONCURRENCY} luồng (${totalChunks} phần còn lại)...`
          : `Đang dịch song song ${CONCURRENCY} luồng (${totalChunks} phần)...`
      );
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, () => translateChunkWorker()));
  }
  if (fatalError) throw fatalError;

  const out = workingBlocks.map(({ _tmHit, ...b }) =>
    isClientSkippedBlock(b, apiOptions.targetLang) ? { ...b, translated: b.source } : b
  );

  // If user clicked Cancel, return partial progress cleanly so nothing completed so far is lost!
  if (isAborted()) {
    storeTmBlocks(out, apiOptions).catch(() => {});
    return out;
  }

  // Targeted audit & retry pass for ANY missed or partially-English prose block (two rounds: the model is often just busy for a few seconds)
  for (let retryRound = 0; retryRound < 2; retryRound++) {
  const missedIndices = [];
  out.forEach((b, idx) => {
    if (isClientBlockUnderTranslated(b, apiOptions)) missedIndices.push(idx);
  });

  if (retryRound > 0 && missedIndices.length > 0 && !quotaExhausted && !isAborted()) await new Promise((r) => setTimeout(r, 3000));
  if (missedIndices.length > 0 && apiOptions.sourceLang !== apiOptions.targetLang && !quotaExhausted && !isAborted()) {
    if (onProgress) {
      onProgress(totalChunks, Math.max(1, totalChunks), total, total, `Đang rà soát & dịch bổ sung ${missedIndices.length} câu/đoạn còn sót...`);
    }
    const retryBatches = [];
    for (let i = 0; i < missedIndices.length; i += 30) {
      retryBatches.push(missedIndices.slice(i, i + 30));
    }
    let nextBatch = 0;
    const retryWorker = async () => {
      while (nextBatch < retryBatches.length && !quotaExhausted && !isAborted()) {
        const idxBatch = retryBatches[nextBatch++];
        const sub = idxBatch.map((idx) => out[idx]);
        try {
          const res = await api.translateBlocks({ blocks: sub, ...apiOptions, forceRetranslateFromSource: true });
          (res.blocks || []).forEach((tb, j) => {
            if (idxBatch[j] !== undefined) out[idxBatch[j]] = tb;
          });
        } catch (err) {
          // keep best available
          if (err?.code === 'VOLUME_LIMIT' && !quotaExhausted) {
            showToast(err.message, 9000);
            quotaExhausted = true;
          }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, retryBatches.length) }, () => retryWorker()));
  } else break;
  }

  // What the cloud could not translate (quota, errors) is finished by the browser's own translator when it has one
  if (apiOptions.sourceLang !== apiOptions.targetLang && !isAborted() && deviceTranslatorSupported()) {
    const keepEdits = !apiOptions.forceRetranslateFromSource;
    const left = out.map((b, i) => (!(keepEdits && b.edited) && isClientBlockUnderTranslated(b, apiOptions) ? i : -1)).filter((i) => i >= 0);
    if (left.length) {
      if (onProgress) onProgress(totalChunks, Math.max(1, totalChunks), total, total, `Đang dịch nốt ${left.length} đoạn bằng bộ dịch miễn phí ngay trên máy...`);
      try {
        const asked = left.map((i) => out[i]);
        const done = await translateBlocksOnDevice(asked, { ...apiOptions, documentBlocks: out, signal });
        done.forEach((b, j) => {
          if (b !== asked[j]) out[left[j]] = b; // untouched blocks come back as they were
        });
      } catch (err) {
        console.warn('Device translation not available:', err?.message || err);
      }
    }
  }

  // Dropped [n] citations and leaked ⟦…⟧ tokens are put right once more here: the retry pass above bypasses the per-chunk repair
  for (let i = 0; i < out.length; i++) out[i] = repairBlockCitations(out[i]);

  // Persist freshly translated prose blocks into Translation Memory (IndexedDB)
  storeTmBlocks(out, apiOptions).catch(() => {});

  // Parallel multi-threaded stage: run Native Table translation, Math-word translation, and Figure OCR + Label translation CONCURRENTLY!
  const srcById = new Map(blocks.map((b) => [b.id, b]));
  const preparedBlocks = out.map((b) =>
    b.type === 'figure' && !b.figTexts && srcById.get(b.id)?.figTexts ? { ...b, figTexts: srcById.get(b.id).figTexts } : b
  );

  if (apiOptions.sourceLang !== apiOptions.targetLang && !quotaExhausted && !isAborted()) {
    const hasTables = preparedBlocks.some((b) => b.type === 'table');
    const hasMath = preparedBlocks.some((b) => b.type === 'figure' && b.mathTex);
    const hasRasterFigs = preparedBlocks.some((b) => b.type === 'figure' && !b.figOcr && !b.figTexts);
    const hasFigTexts = preparedBlocks.some((b) => b.type === 'figure' && b.figTexts);

    if ((hasTables || hasMath || hasRasterFigs || hasFigTexts) && onProgress) {
      onProgress(totalChunks, Math.max(1, totalChunks), total, total, 'Đang dịch song song bảng biểu, công thức và chữ trong sơ đồ/hình ảnh...');
    }

    const translateSlice = async (fake) => {
      try {
        const r = await api.translateBlocks({ blocks: fake, ...apiOptions, forceRetranslateFromSource: true });
        return r.blocks;
      } catch (err) {
        // only a failed request goes to the device: what a model left unchanged (names, symbols) stays unchanged
        if (err?.status === 401 || !deviceTranslatorSupported()) throw err;
        return translateBlocksOnDevice(fake, { ...apiOptions, signal });
      }
    };

    const [tableBlocks, mathBlocks, figBlocks] = await Promise.all([
      hasTables
        ? translateTableCells(preparedBlocks, translateSlice, 40, 3, {
            sourceLang: apiOptions.sourceLang,
            targetLang: apiOptions.targetLang
          }).catch((err) => {
            if (err?.status === 401) throw err;
            return preparedBlocks;
          })
        : Promise.resolve(preparedBlocks),
      hasMath
        ? translateMathWords(preparedBlocks, translateSlice).catch((err) => {
            if (err?.status === 401) throw err;
            return preparedBlocks;
          })
        : Promise.resolve(preparedBlocks),
      (async () => {
        let cur = preparedBlocks;
        if (hasRasterFigs && !isAborted()) {
          try {
            cur = await ocrRasterFigures(cur, (b) => getBlockAsset(b).imageUrl, (url) => api.ocrFigure(url), 3, 16);
          } catch (err) {
            if (err?.status === 401) throw err;
          }
        }
        if (cur.some((b) => b.type === 'figure' && b.figTexts) && !isAborted()) {
          try {
            cur = await translateFigureTexts(cur, translateSlice, 30, 3, {
              sourceLang: apiOptions.sourceLang,
              targetLang: apiOptions.targetLang
            });
          } catch (err) {
            if (err?.status === 401) throw err;
          }
        }
        return cur;
      })()
    ]);

    // Merge parallel table, math, and figure outputs back into each block cleanly by index
    return preparedBlocks.map((orig, idx) => {
      let merged = orig;
      if (orig.type === 'table' && tableBlocks[idx]?.translated) {
        merged = { ...merged, translated: tableBlocks[idx].translated };
      }
      if (orig.type === 'figure') {
        const m = mathBlocks[idx];
        const f = figBlocks[idx];
        if (m?.mathTexTranslated) merged = { ...merged, mathTexTranslated: m.mathTexTranslated };
        if (f?.figOcr) merged = { ...merged, figOcr: f.figOcr };
        if (f?.figTexts) merged = { ...merged, figTexts: f.figTexts };
      }
      return merged;
    });
  }
  return preparedBlocks;
}

/**
 * Saved PDF documents keep the text blocks extracted by the version that created them. When the extractor has improved
 * and the original PDF is still stored, re-extract it before translating so the fixes (columns, accents, headers...) apply.
 */
/** Options for the PDF engine: the layout-AI page detector when it is enabled and available (status text goes to the loader). */
async function pdfExtractOptions() {
  try {
    const provider = await createLayoutProvider({
      onStatus: (t) => {
        if (t && els.loaderSubtitle) els.loaderSubtitle.textContent = t;
      }
    });
    const tableProvider = await createTableProvider().catch(() => null);
    return {
      ...(provider ? { layoutProvider: provider } : {}),
      ...(tableProvider ? { tableProvider } : {})
    };
  } catch {
    return {};
  }
}

async function refreshOutdatedPdfExtraction(doc) {
  try {
    if (!doc?.id || !isPdfDoc(doc) || !doc.sourceMeta?.hasOriginalPdf) return;
    if ((doc.sourceMeta.extractVersion || 0) >= EXTRACT_VERSION) return;
    const buf = await api.fetchDocumentPdf(doc.id);
    if (!buf || buf.byteLength === 0) return;
    els.loaderSubtitle.textContent = 'Đang trích xuất lại tài liệu bằng bộ đọc PDF mới nhất...';
    const file = new File([buf], doc.sourceMeta.fileName || 'document.pdf', { type: 'application/pdf' });
    const pdfData = await extractPdfRepairing(file, null, await pdfExtractOptions());
    const { leanBlocks, assetsMap } = extractAndStripPdfAssets(pdfData.blocks);
    doc.blocks = leanBlocks;
    doc.title = pdfData.title || doc.title;
    doc.sourceType = pdfData.sourceType;
    doc.sourceMeta = { ...pdfData.sourceMeta, hasOriginalPdf: true, hasVisualPdf: true };
    state.pdfVisualCache.set(doc.id, pdfData.visualPages);
    setDocumentPdfAssets(doc.id, assetsMap);
    state.pdfMissingDocs.delete(doc.id);
  } catch (err) {
    console.warn('Re-extract of saved PDF skipped:', err);
  }
}

/** Prose blocks that still have no translation (blocks the user edited are theirs). */
const missedBlocks = (blocks, options) => blocks.filter((b) => !b.edited && isClientBlockUnderTranslated(b, options));

/** The bar says how the job ended, then leaves by itself. */
function finishLiveProgress(text, ms = 2500) {
  setLiveTranslateProgress(100, text, true, true);
  liveBarTimer = setTimeout(() => setLiveTranslateProgress(0, '', false), ms);
}

/** Say what was actually done instead of a fixed "100%": what is still missing, and what only a free engine produced. */
function reportTranslationOutcome(blocks, options, done = 'Đã dịch xong tài liệu & lưu Bộ nhớ dịch (TM)') {
  schedulePdfPrewarm();
  const prose = blocks.filter((b) => !isClientSkippedBlock(b));
  const missed = missedBlocks(prose, options).length;
  if (missed) {
    finishLiveProgress(`Đã dịch ${prose.length - missed}/${prose.length} đoạn — còn ${missed} đoạn chưa dịch được.`, 10000);
    const msg = `Còn ${missed}/${prose.length} đoạn chưa dịch được.`;
    if (deviceTranslatorSupported()) showActionToast(msg, 'Dịch nốt trên máy (miễn phí)', fillMissedOnDevice, 15000);
    else showToast(`${msg} Hãy bấm "Dịch tài liệu" lại sau ít phút.`, 8000);
    return;
  }
  finishLiveProgress(`Đã dịch đủ ${prose.length}/${prose.length} đoạn & bảo toàn định dạng!`);
  const spare = prose.filter((b) => b.translatedBy && !b.kept).length;
  if (spare) showToast(`Đã dịch đủ; ${spare} đoạn do bộ dịch miễn phí làm nên kém mượt hơn AI. Khi có lại lượt AI, bấm "Dịch tài liệu" để nâng chất lượng.`, 9000);
  else showToast(done);
}

/** Start the browser translator's one-time download during a click (only a user gesture may start it). */
const primeFromUi = () => primeDeviceTranslator(els.sourceLangSelect.value, els.targetLangSelect.value);

/** Translate tables with the browser's translator (used when no cloud engine is taking part). */
function translateTablesOnDevice(blocks, options) {
  return translateTableCells(blocks, (cells) => translateBlocksOnDevice(cells, options), 40, 1, {
    sourceLang: options.sourceLang,
    targetLang: options.targetLang
  });
}

/** Finish only what is still untranslated, with the browser's own translator (free, nothing counted). */
async function fillMissedOnDevice() {
  const doc = state.activeDoc;
  if (!doc || state.translateAbortController) return;
  const options = { sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value, domain: els.domainSelect.value, glossary: state.glossary };
  primeDeviceTranslator(options.sourceLang, options.targetLang); // still inside the click
  const missed = missedBlocks(doc.blocks, options);
  if (!missed.length) {
    showToast('Không còn đoạn nào thiếu bản dịch.');
    return;
  }
  try {
    els.translateBtn.disabled = true;
    // the two halves of a paragraph cut by a page break are translated as one
    const { blocks: merged, expand } = joinSplitParagraphs(missed);
    const done = expand(
      await translateBlocksOnDevice(merged, {
        ...options,
        documentBlocks: doc.blocks,
        onProgress: (n, total) => setLiveTranslateProgress(Math.min(98, (n / total) * 100), `Đang dịch nốt trên máy ${n}/${total} đoạn...`, true),
        onDownload: (f) => setLiveTranslateProgress(2, `Đang tải gói ngôn ngữ của trình duyệt (${Math.round(f * 100)}%, chỉ một lần)...`, true)
      })
    );
    if (state.activeDoc !== doc) return; // another document was opened meanwhile
    const fresh = new Map(done.filter((b) => typeof b.translated === 'string' && b.translated.trim()).map((b) => [b.id, b]));
    doc.blocks = doc.blocks.map((b) => (fresh.has(b.id) ? { ...b, translated: fresh.get(b.id).translated, translatedBy: fresh.get(b.id).translatedBy, kept: fresh.get(b.id).kept } : b));
    await persistActiveDocument();
    renderWorkspacePanes();
    reportTranslationOutcome(doc.blocks, options);
  } catch (err) {
    setLiveTranslateProgress(0, '', false);
    showToast(`Không dịch được trên máy: ${err.message}`, 6000);
  } finally {
    els.translateBtn.disabled = false;
  }
}

/** The whole document with the browser's translator: no run counted, no token spent, the text stays on the computer. */
async function runDeviceTranslation(doc, sourceLang, targetLang) {
  const options = { sourceLang, targetLang, domain: els.domainSelect.value, glossary: state.glossary };
  try {
    if (els.offlineTranslateBtn) els.offlineTranslateBtn.disabled = true;
    await runHeavyLoader(
      'Dịch miễn phí ngay trên máy (bộ dịch của trình duyệt)',
      '0 lượt dịch, 0 token · văn bản không rời khỏi máy',
      async () => {
        const { blocks: merged, expand } = joinSplitParagraphs(doc.blocks);
        const prose = expand(
          await translateBlocksOnDevice(merged, {
            ...options,
            onProgress: (n, total) => setLoaderProgress(Math.min(92, Math.round(10 + (n / total) * 80)), `Đang dịch ${n}/${total} đoạn trên máy...`),
            onDownload: (f) => setLoaderProgress(8, `Đang tải gói ngôn ngữ của trình duyệt (${Math.round(f * 100)}%, chỉ một lần)...`)
          })
        );
        setLoaderProgress(94, 'Đang dịch bảng biểu trên máy...');
        const translated = await translateTablesOnDevice(prose, options);
        Object.assign(doc, { sourceLang, targetLang, blocks: translated });
        state.aiBlockOriginals.clear();
        await persistActiveDocument();
        renderWorkspacePanes();
      }
    );
    reportTranslationOutcome(doc.blocks, options);
  } catch (err) {
    showToast(`Không dịch được trên máy: ${err.message}`, 6000);
  } finally {
    if (els.offlineTranslateBtn) els.offlineTranslateBtn.disabled = false;
  }
}

async function translateActiveDocument(forceRetranslateFromSource = true) {
  if (!requireAuth('dịch tài liệu học thuật')) return;
  if (!state.activeDoc) return;
  if (!isDocumentBodyLoaded(state.activeDoc)) await ensureDocumentLoaded(state.activeDoc);

  // If in paste mode, first parse textarea content
  if (state.inputMode === 'paste') {
    await handleParseAndTranslatePaste();
    return;
  }

  state.activeDoc.sourceLang = els.sourceLangSelect.value;
  state.activeDoc.targetLang = els.targetLangSelect.value;
  state.activeDoc.domain = els.domainSelect.value;
  state.activeDoc.blocks = state.activeDoc.blocks.map((b) =>
    b.type === 'authors' && translateStandardHeading(b.source, state.activeDoc.sourceLang, state.activeDoc.targetLang) !== null ? { ...b, type: 'heading', level: 2 } : b
  );
  state.activeDoc.tone = els.toneSelect.value;

  // 'Translate again' on a text the AI already translated in full asks for a new translation; otherwise the shared memory may answer
  const prose = state.activeDoc.blocks.filter((b) => !isClientSkippedBlock(b));
  const fresh = Boolean(forceRetranslateFromSource) && prose.length > 0 && prose.every((b) => b.translated && !b.translatedBy) &&
    missedBlocks(prose, { sourceLang: state.activeDoc.sourceLang, targetLang: state.activeDoc.targetLang }).length === 0;

  const ctl = new AbortController();
  state.translateAbortController = ctl;

  // Lightweight in-place DOM patcher for live streaming (ZERO full re-render / ZERO layout thrash!)
  const patchTranslatedBlocksInPlace = (partialBlocks) => {
    if (!state.activeDoc || !Array.isArray(partialBlocks)) return;
    const isVisual = els.targetPane.classList.contains('pdf-visual-mode');
    for (const b of partialBlocks) {
      if (!b || !b.id || typeof b.translated !== 'string' || !b.translated.trim()) continue;
      const el = els.targetPane.querySelector(
        isVisual ? `.paper-block[data-block-id="${b.id}"]` : `.doc-block[data-block-id="${b.id}"]`
      );
      if (!el || el.dataset.streamSig === b.translated) continue;
      el.dataset.streamSig = b.translated;
      el.innerHTML = isVisual
        ? buildPaperBlockInnerHtml(b, state.glossary, true)
        : renderBlockInner(b, 'target');
    }
  };

  try {
    els.translateBtn.disabled = true;
    setLiveTranslateProgress(0, 'Đang chuẩn bị dịch cuốn chiếu (0%) — bạn có thể đọc ngay khi từng phần hoàn tất...', true);
    await refreshOutdatedPdfExtraction(state.activeDoc);
    setLiveTranslateProgress(8, 'Đang kiểm tra Bộ nhớ dịch (TM) & phân luồng dịch song song...', true);

    const translatedBlocks = await translateBlocksProgressively(
      state.activeDoc.blocks,
      {
        sourceLang: state.activeDoc.sourceLang,
        targetLang: state.activeDoc.targetLang,
        domain: state.activeDoc.domain,
        tone: state.activeDoc.tone,
        glossary: state.glossary,
        forceRetranslateFromSource,
        fresh,
        signal: ctl.signal,
        onChunkUpdate: (partialBlocks) => {
          if (!state.activeDoc) return;
          state.activeDoc.blocks = partialBlocks;
          requestAnimationFrame(() => patchTranslatedBlocksInPlace(partialBlocks));
        }
      },
      (chunkIdx, totalChunks, doneBlocks, totalBlocks, customMsg) => {
        const ratio = totalChunks > 0 ? chunkIdx / totalChunks : 1;
        const pct = Math.min(98, Math.max(10, Math.round(12 + ratio * 84)));
        setLiveTranslateProgress(
          pct,
          customMsg || `Đang dịch cuốn chiếu ${chunkIdx}/${totalChunks} phần (${doneBlocks}/${totalBlocks} khối) — đã hiện bản dịch bên dưới...`,
          true
        );
      }
    );

    state.activeDoc.blocks = translatedBlocks;
    state.aiBlockOriginals.clear();
    await persistActiveDocument();
    renderWorkspacePanes();

    if (ctl.signal.aborted) {
      finishLiveProgress('Đã dừng dịch theo yêu cầu — các phần đã dịch xong vẫn được lưu lại.');
      showToast('Đã dừng dịch — giữ nguyên các phần đã hoàn thành');
    } else {
      reportTranslationOutcome(translatedBlocks, { sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value });
    }
  } catch (err) {
    setLiveTranslateProgress(0, '', false);
    if (err?.status === 429 && err?.code === 'DAILY_LIMIT') {
      showActionToast(
        `${err.message}`,
        'Dịch miễn phí trên máy',
        () => runOfflineBrowserTranslation(),
        15000
      );
    } else {
      showToast(`Lỗi dịch: ${err.message}`);
    }
  } finally {
    state.translateAbortController = null;
    els.translateBtn.disabled = false;
  }
}

async function handleFileUpload(file) {
  if (!file) return;
  if (!requireAuth('tải tài liệu lên để dịch thuật', () => openUploadModalGuarded())) return;
  els.uploadModal.classList.add('hidden');
  setInputMode('document');

  const isTextLike = /\.(txt|md|tex)$/i.test(file.name);
  const isPdf = /\.pdf$/i.test(file.name);
  const isDocx = /\.docx$/i.test(file.name);

  try {
    let extractedVisualPages = null;
    let extractedPdfBytes = null;
    let originalDocxBytes = null;
    let extractedAssetsMap = null;
    let scannedPagesNote = 0;

    const parsedDoc = await runHeavyLoader(
      `Đang phân tích file "${file.name}"...`,
      'Giữ nguyên 100% bố cục, màu sắc, ảnh, bảng biểu & định dạng PDF gốc',
      async () => {
        if (isPdf) {
          try {
            const extractOpts = await pdfExtractOptions();
            const pdfData = await extractPdfRepairing(
              file,
              (p, total) => {
                els.loaderSubtitle.textContent = `Đang trích xuất bố cục, hình ảnh & bảng biểu trang ${p}/${total}${extractOpts.layoutProvider ? ' (có AI bố cục)' : ''}...`;
              },
              extractOpts
            );
            const totalPdfPages = pdfData.sourceMeta?.pages || 0;
            const readPdfPages = pdfData.sourceMeta?.renderedPages || totalPdfPages;
            if (totalPdfPages > readPdfPages) {
              showToast(`File có ${totalPdfPages} trang, app đọc ${readPdfPages} trang đầu. Các trang sau giữ nguyên bản gốc khi xuất PDF.`, 12000);
            }
            // A scan (pictures of pages, no text layer) has nothing to translate: say so now instead of spending a run on an empty document
            if ((pdfData.sourceMeta?.scannedRatio || 0) >= 0.8) {
              // A scan has no text layer: read each page with Gemini Vision, then translate the recognised text
              try {
                return await translateScannedPdf(file, pdfData);
              } catch (scanErr) {
                scanErr.scanFlow = true;
                throw scanErr;
              }
            }
            extractedVisualPages = pdfData.visualPages;
            extractedPdfBytes = pdfData.pdfBytes;
            // Keep cropped PNG figures/logos scoped cleanly to this uploaded document (zero cross-doc collisions!)
            const { leanBlocks, assetsMap } = extractAndStripPdfAssets(pdfData.blocks);
            extractedAssetsMap = assetsMap;

            els.loaderSubtitle.textContent = `Đang biên dịch toàn bộ ${leanBlocks.length} khối học thuật giữ nguyên bố cục chuẩn xuất bản...`;
            applyAutoLanguages(leanBlocks);
            const translatedBlocks = await translateBlocksProgressively(
              leanBlocks,
              {
                sourceLang: els.sourceLangSelect.value,
                targetLang: els.targetLangSelect.value,
                domain: els.domainSelect.value,
                tone: els.toneSelect.value,
                glossary: state.glossary,
                forceRetranslateFromSource: true,
                pageImages: pageImagesOf(pdfData.visualPages)
              },
              (chunkIdx, totalChunks, doneBlocks, totalBlocks, customMsg) => {
                const pct = Math.min(96, Math.round(35 + (chunkIdx / Math.max(1, totalChunks)) * 60));
                setLoaderProgress(
                  pct,
                  customMsg || `Đang dịch phần ${chunkIdx}/${totalChunks} (${doneBlocks}/${totalBlocks} khối trên ${pdfData.visualPages.length} trang)...`
                );
              }
            );
            // pages that are only pictures and could not be read
            scannedPagesNote = translatedBlocks.filter((b) => b.isPageScan).length;

            return {
              title: pdfData.title,
              folderId: state.activeFolderId || 'all',
              sourceType: pdfData.sourceType,
              sourceMeta: pdfData.sourceMeta,
              sourceLang: els.sourceLangSelect.value,
              targetLang: els.targetLangSelect.value,
              domain: els.domainSelect.value,
              tone: els.toneSelect.value,
              blocks: translatedBlocks
            };
          } catch (pdfErr) {
            if (pdfErr?.status === 401 || pdfErr?.code === 'SCANNED_PDF' || pdfErr?.code === 'PDF_PASSWORD' || pdfErr?.code === 'PDF_INVALID' || pdfErr?.scanFlow) throw pdfErr;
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

        let parsed = null;
        if (isTextLike && /\.tex$/i.test(file.name) && /\\begin\{document\}/.test(payload.plainText || '')) {
          try {
            const p = parseLatexPaper(payload.plainText, { fileName: file.name });
            if (p.blocks.filter((b) => b.type === 'paragraph').length >= 2) parsed = p;
          } catch (texErr) {
            console.warn('LaTeX parse failed, using generic parser:', texErr);
          }
        }
        if (isDocx) {
          try {
            const buf = await file.arrayBuffer();
            const inplace = await parseDocxForTranslation(buf, file.name);
            if (inplace.blocks.length) {
              originalDocxBytes = buf;
              parsed = {
                title: inplace.title,
                sourceType: 'docx',
                sourceMeta: {
                  fileName: file.name,
                  pages: Math.max(1, Math.ceil(inplace.blocks.length / 18)),
                  layout: 'single-column',
                  citationId: 'File DOCX',
                  inplaceDocx: true
                },
                blocks: inplace.blocks
              };
            }
          } catch (docxErr) {
            console.warn('In-place DOCX parse failed, using text extraction:', docxErr);
          }
        }
        if (!parsed) parsed = await api.uploadFile(payload);
        applyAutoLanguages(parsed.blocks);
        const translatedBlocks = await translateBlocksProgressively(
          parsed.blocks,
          {
            sourceLang: els.sourceLangSelect.value,
            targetLang: els.targetLangSelect.value,
            domain: els.domainSelect.value,
            tone: els.toneSelect.value,
            glossary: state.glossary,
            forceRetranslateFromSource: true
          },
          (chunkIdx, totalChunks, doneBlocks, totalBlocks, customMsg) => {
            const pct = Math.min(96, Math.round(30 + (chunkIdx / Math.max(1, totalChunks)) * 65));
            setLoaderProgress(
              pct,
              customMsg || `Đang dịch phần ${chunkIdx}/${totalChunks} (${doneBlocks}/${totalBlocks} đoạn)...`
            );
          }
        );

        if (parsed.sourceMeta?.inplaceDocx) {
          for (const b of translatedBlocks) {
            if (/⟦[FN]\d+⟧/.test(`${b.source}${b.translated}`)) {
              b.dxSource = b.source;
              b.dxTranslated = b.translated;
              b.source = stripDocxMarks(b.source);
              b.translated = stripDocxMarks(b.translated);
            }
          }
        }
        return {
          title: parsed.title,
          folderId: state.activeFolderId || 'all',
          sourceType: parsed.sourceType,
          sourceMeta: parsed.sourceMeta,
          sourceLang: els.sourceLangSelect.value,
          targetLang: els.targetLangSelect.value,
          domain: els.domainSelect.value,
          tone: els.toneSelect.value,
          blocks: translatedBlocks
        };
      }
    );

    state.activeDoc = parsedDoc;
    const storedInCloud = await persistActiveDocument();
    if (extractedVisualPages && state.activeDoc?.id) {
      state.pdfVisualCache.set(state.activeDoc.id, extractedVisualPages);
      setDocumentPdfAssets(state.activeDoc.id, extractedAssetsMap);
      state.pdfMissingDocs.delete(state.activeDoc.id);
      state.pdfViewMode = 'visual';
      if (extractedPdfBytes) {
        // Persist original PDF binary to IndexedDB + MongoDB Atlas so Left Pane ALWAYS shows original PDF!
        const savedId = state.activeDoc.id;
        api.uploadDocumentPdf(savedId, extractedPdfBytes, { cloud: storedInCloud }).then((r) => { if (r?.saved !== false) { pdfSaved.add(savedId); trimPdfVisuals(); } }).catch(() => {});
      }
    }
    if (originalDocxBytes && state.activeDoc?.id) {
      await api.saveOriginalDocx(state.activeDoc.id, originalDocxBytes);
    }
    renderWorkspacePanes();
    reportTranslationOutcome(
      state.activeDoc.blocks,
      { sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value },
      extractedVisualPages
        ? `Đã giữ nguyên style & dịch "${file.name}" (${extractedVisualPages.length} trang PDF)${scannedPagesNote ? ` — lưu ý: ${scannedPagesNote} trang ảnh quét chưa đọc được chữ` : ''}`
        : `Đã nhập và dịch "${file.name}" thành công`
    );
  } catch (err) {
    showToast(`Không thể xử lý file: ${err.message}`);
  } finally {
    resetLangTouched();
  }
}

/* ---------- Paper search (OpenAlex) ---------- */
let paperSearchState = { q: '', page: 1, total: 0, results: [] };

function paperCardHtml(p, i) {
  const meta = [p.authors, p.year, p.venue].filter(Boolean).map(escapeHtml).join(' · ');
  const abs = p.abstract ? escapeHtml(p.abstract) : '<em>Không có tóm tắt trong cơ sở dữ liệu.</em>';
  const cite = p.cited ? `<span class="paper-chip">${p.cited.toLocaleString('vi-VN')} trích dẫn</span>` : '';
  const oa = p.pdf ? '<span class="paper-chip oa">PDF miễn phí</span>' : p.isOa ? '<span class="paper-chip">Mở (chỉ trang web)</span>' : '<span class="paper-chip">Cần quyền truy cập</span>';
  const absKey = p.arxivId || p.doi;
  return `<article class="paper-card" data-i="${i}">
    <h5>${escapeHtml(p.title)}</h5>
    <div class="paper-meta">${meta}</div>
    <div class="paper-chips">${oa}${cite}${p.lang && p.lang !== 'en' ? `<span class="paper-chip">${escapeHtml(p.lang)}</span>` : ''}</div>
    <p class="paper-abs">${abs}</p>
    <div class="paper-actions">
      ${p.pdf ? '<button type="button" class="btn-primary" data-act="pdf">Dịch toàn văn (PDF)</button>' : ''}
      ${p.arxivId ? '<button type="button" class="btn-primary" data-act="tex" title="Dịch thẳng từ mã nguồn .tex của arXiv: công thức giữ nguyên LaTeX">Dịch từ mã nguồn LaTeX</button>' : ''}
      ${absKey ? '<button type="button" class="btn-outline" data-act="abs">Dịch tóm tắt</button>' : ''}
      ${p.abstract ? '<button type="button" class="btn-outline" data-act="more">Xem đủ tóm tắt</button>' : ''}
      ${p.url ? `<a class="btn-outline" href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer">Trang gốc ↗</a>` : ''}
    </div>
  </article>`;
}

function renderPaperResults(append = false) {
  const box = els.paperResults;
  const { results, total, q } = paperSearchState;
  if (!results.length) {
    box.innerHTML = `<p class="paper-empty">Không tìm thấy bài nào cho “${escapeHtml(q)}”. Thử từ khóa tiếng Anh hoặc bỏ lọc “chỉ bài có PDF miễn phí”.</p>`;
    return;
  }
  const more = results.length < total ? '<button type="button" class="btn-outline paper-more" data-act="next">Xem thêm kết quả</button>' : '';
  box.innerHTML = `<div class="paper-count">${total.toLocaleString('vi-VN')} kết quả — hiển thị ${results.length}</div>${results.map(paperCardHtml).join('')}${more}`;
  if (append) box.scrollTop = box.scrollTop;
}

async function runPaperSearch(page = 1) {
  const q = els.paperSearchInput.value.trim();
  if (q.length < 2) return;
  els.paperResults.classList.remove('hidden');
  els.paperSearchBtn.disabled = true;
  if (page === 1) els.paperResults.innerHTML = '<p class="paper-empty">Đang tìm...</p>';
  try {
    const data = await searchPapers(
      { q, sort: els.paperSearchSort.value, oaOnly: els.paperSearchOa.checked, page, perPage: 10 },
      { remote: api.remotePapers }
    );
    if (!data) {
      els.paperResults.innerHTML = '<p class="paper-empty">Không kết nối được kho bài báo (mạng hoặc đã quá giới hạn lượt tra). Thử lại sau ít phút.</p>';
      return;
    }
    paperSearchState = {
      q,
      page,
      total: data.total,
      results: page === 1 ? data.results : paperSearchState.results.concat(data.results)
    };
    renderPaperResults(page > 1);
  } finally {
    els.paperSearchBtn.disabled = false;
  }
}

async function translatePaperPdf(p) {
  if (!requireAuth('dịch toàn văn bài báo', () => openUploadModalGuarded(true))) return;
  try {
    showToast('Đang tải PDF của bài báo...', 4000);
    const blob = await api.fetchPaperPdf(p.pdf);
    const base = (p.title || 'paper').replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 60) || 'paper';
    await handleFileUpload(new File([blob], `${base}.pdf`, { type: 'application/pdf' }));
  } catch (err) {
    if (err?.status === 401) return;
    showToast(`${err?.message || 'Không tải được PDF.'}${p.url && !err?.noProxy ? ' Bạn có thể mở trang gốc, tải về rồi kéo thả vào đây.' : ''}`, 7000);
  }
}

function onPaperResultsClick(e) {
  const btn = e.target.closest('[data-act]');
  if (!btn) return;
  if (btn.dataset.act === 'next') return void runPaperSearch(paperSearchState.page + 1);
  const card = btn.closest('.paper-card');
  const p = card && paperSearchState.results[Number(card.dataset.i)];
  if (!p) return;
  if (btn.dataset.act === 'pdf') translatePaperPdf(p);
  else if (btn.dataset.act === 'abs') handleUrlImport(p.arxivId || p.doi, { abstractOnly: true });
  else if (btn.dataset.act === 'tex') handleUrlImport(p.arxivId, { requireSource: true });
  else if (btn.dataset.act === 'more') card.classList.toggle('open');
}

/** arXiv id found in a link / id, or null. */
function arxivIdFrom(text) {
  const m = String(text || '').match(/(?:arxiv\.org\/(?:abs|pdf|html)\/|arxiv:)?(\d{4}\.\d{4,5})(?:v\d+)?/i);
  return m ? m[1] : null;
}

/** Full text from the paper's LaTeX source (arXiv e-print). Returns the parsed document or null (then the caller falls back). */
async function loadArxivLatexSource(id, { requireSource = false } = {}) {
  try {
    els.loaderSubtitle.textContent = 'Đang tải mã nguồn LaTeX của bài từ arXiv...';
    const src = await api.fetchArxivSource(id);
    const parsed = parseLatexPaper(src.tex, { bbl: src.bbl, id });
    const real = parsed.blocks.filter((b) => b.type === 'paragraph').length;
    if (real < 3) throw new Error('Không đọc được nội dung từ mã nguồn LaTeX của bài này.');
    parsed.title = `${parsed.title} (arXiv:${id})`;
    return parsed;
  } catch (err) {
    if (err?.status === 401) throw err;
    if (requireSource) throw err;
    console.warn('arXiv source unavailable, falling back:', err);
    return null;
  }
}

async function handleUrlImport(url, { abstractOnly = false, requireSource = false } = {}) {
  if (!url.trim()) return;
  if (!requireAuth('nhập bài báo từ arXiv / DOI để dịch thuật', () => openUploadModalGuarded(true))) return;
  els.uploadModal.classList.add('hidden');
  setInputMode('document');

  try {
    const newDoc = await runHeavyLoader(
      'Đang trích xuất bài báo từ arXiv / DOI...',
      `Nguồn: ${url.trim()}`,
      async () => {
        const axId = abstractOnly ? null : arxivIdFrom(url);
        const parsed = (axId && (await loadArxivLatexSource(axId, { requireSource }))) || (await api.parsePaperUrl(url.trim()));
        applyAutoLanguages(parsed.blocks);
        const translatedBlocks = await translateBlocksProgressively(
          parsed.blocks,
          {
            sourceLang: els.sourceLangSelect.value,
            targetLang: els.targetLangSelect.value,
            domain: els.domainSelect.value,
            tone: els.toneSelect.value,
            glossary: state.glossary,
            forceRetranslateFromSource: true
          }
        );

        return {
          title: parsed.title,
          folderId: state.activeFolderId || 'all',
          sourceType: parsed.sourceType,
          sourceMeta: parsed.sourceMeta,
          sourceLang: els.sourceLangSelect.value,
          targetLang: els.targetLangSelect.value,
          domain: els.domainSelect.value,
          tone: els.toneSelect.value,
          blocks: translatedBlocks
        };
      }
    );

    state.activeDoc = newDoc;
    await persistActiveDocument();
    renderWorkspacePanes();
    reportTranslationOutcome(state.activeDoc.blocks, { sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value }, 'Đã tải & dịch bài báo từ liên kết học thuật');
  } catch (err) {
    showToast(`Lỗi tải liên kết: ${err.message}`);
  } finally {
    resetLangTouched();
  }
}

async function handleParseAndTranslatePaste() {
  if (!requireAuth('dán văn bản và dịch thuật', () => setInputMode('paste'))) return;
  const raw = els.pasteTextarea.value.trim();
  if (!raw) {
    showToast('Vui lòng dán văn bản học thuật cần dịch');
    return;
  }

  try {
    els.parseAndTranslatePasteBtn.disabled = true;
    const { blocks } = await api.parseText(raw);
    applyAutoLanguages(blocks);
    const translatedBlocks = await translateBlocksProgressively(blocks, {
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
      folderId: state.activeFolderId || 'all',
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
    reportTranslationOutcome(translatedBlocks, { sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value }, 'Đã phân tích LaTeX/Bảng và hoàn tất bản dịch');
  } catch (err) {
    showToast(`Lỗi dịch văn bản: ${err.message}`);
  } finally {
    els.parseAndTranslatePasteBtn.disabled = false;
    resetLangTouched();
  }
}

/* ==========================================================================
   EXPORT ENGINE (PDF Layout-Preserved, DOCX, Markdown, Bilingual)
   ========================================================================== */
// ⟦F1⟧ formatting and ⟦N1⟧ footnote / picture placeholders travel with the text but are not shown
const stripDocxMarks = (t) => String(t || '').replace(/⟦[FN]\d+⟧/g, '');

function triggerDownload(filename, content, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** <html lang> / dir of the print windows: the right language picks the right CJK glyph set and Arabic reads right to left. */
function printHtmlLang(doc) {
  const t = String(doc?.targetLang || 'vi');
  return t === 'zh' ? 'zh-Hans' : t === 'zh-TW' ? 'zh-Hant' : t;
}
function printHtmlDir(doc) {
  return String(doc?.targetLang || '') === 'ar' ? 'rtl' : 'ltr';
}

function exportLayoutPreservedPdf(doc, twoColumn = false) {
  const fontCls = getPaperMirrorFontClass(doc);
  warmFigureCache(doc);
  const fontFamilyCss =
    getDocFontStack(doc) ||
    (fontCls === 'font-serif'
      ? '"Source Serif 4", "Times New Roman", Georgia, serif'
      : '"Inter", "Segoe UI", Arial, sans-serif');

  const htmlBlocks = (doc.blocks || [])
    .map((b) => {
      if (b.type === 'figure' && !getBlockAsset(b).imageUrl) return '';
      return buildPaperBlockInnerHtml(b, state.glossary, false);
    })
    .filter(Boolean)
    .join('\n');

  const win = window.open('', '_blank', 'width=960,height=800');
  if (!win) {
    showToast('Trình duyệt đang chặn cửa sổ in PDF — vui lòng cho phép popup');
    return;
  }

  win.document.write(`<!DOCTYPE html>
  <html lang="${printHtmlLang(doc)}" dir="${printHtmlDir(doc)}">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(doc.title)} — PPP Translate ${twoColumn ? '2-Column Paper' : 'PDF'}</title>
    <link href="https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,600;0,700;1,400&family=Source+Serif+4:ital,wght@0,400;0,600;0,700;1,400&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="${new URL('vendor/katex/katex.min.css', document.baseURI).href}" />
    <style>
      @page { margin: ${twoColumn ? '15mm' : '18mm'}; size: A4; }
      * { box-sizing: border-box; font-family: ${fontFamilyCss} !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { color: #141821; line-height: ${twoColumn ? '1.5' : '1.6'}; font-size: ${twoColumn ? '9.6pt' : '10.4pt'}; max-width: 820px; margin: 0 auto; padding: 14px; background: #fff; }
      .paper-body { ${twoColumn ? 'column-count: 2; column-gap: 22px;' : ''} }
      .paper-masthead, .paper-title, .paper-authors, .paper-affiliation, .paper-table-wrap, .paper-figure-wrap, .paper-copyright { ${twoColumn ? 'column-span: all;' : ''} }
      .paper-masthead { display: flex; justify-content: space-between; align-items: center; gap: 16px; border-bottom: 1.5px solid #cbd5e1; padding-bottom: 10px; margin-bottom: 14px; font-size: 0.85em; }
      .mast-journal-name { font-weight: 700; font-size: 1.06em; }
      .paper-masthead-logo { max-height: 52px; max-width: 160px; object-fit: contain; }
      .paper-section-tag { font-size: 0.86em; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; border-left: 3px solid #1d3e8a; padding-left: 8px; margin: 12px 0 5px; }
      .paper-title { font-size: 1.38em; font-weight: 700; line-height: 1.3; margin: 6px 0 9px; color: #0f172a; }
      .paper-authors { font-weight: 700; margin: 2px 0 6px; }
      .paper-authors sup, .paper-affiliation sup { font-size: 0.72em; vertical-align: super; }
      .paper-affiliation { font-size: 0.86em; font-style: italic; color: #334155; margin: 1px 0 2px; }
      .paper-affiliation.is-corresponding { font-style: normal; margin: 5px 0 9px; color: #1e293b; }
      .paper-info-bar { font-size: 0.84em; color: #334155; background: #f8fafc; border-top: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; padding: 6px 9px; margin: 6px 0 12px; }
      .paper-heading { font-size: 1.08em; font-weight: 700; color: #0f172a; margin: 13px 0 5px; break-after: avoid; }
      .paper-paragraph { text-align: justify; margin: 0 0 7px; }
      .paper-paragraph.indented { text-indent: 2em; }
      .paper-bullet { display: grid; grid-template-columns: 14px 1fr; gap: 6px; padding-left: 16px; margin: 4px 0 6px; text-align: justify; }
      .paper-figure-wrap { margin: 12px 0 5px; text-align: center; break-inside: avoid; }
      .paper-figure-img { max-width: 94%; max-height: 115mm; width: auto; height: auto; }
      .paper-caption { font-size: 0.91em; font-weight: 700; text-align: center; margin: 4px 0 10px; }
      .paper-table-wrap { margin: 8px 0 14px; break-inside: avoid; }
      .paper-table { width: 100%; border-collapse: collapse; font-size: 0.89em; line-height: 1.44; }
      .paper-table th, .paper-table td { border: 1px solid #334155; padding: 5px 8px; text-align: start; vertical-align: top; }
      .paper-table thead th { background: #f1f5f9; font-weight: 700; }
      .paper-note-line { font-size: 0.94em; margin: 4px 0; text-align: justify; }
      .paper-ref-row { display: grid; grid-template-columns: 34px 1fr; gap: 8px; font-size: 0.9em; line-height: 1.48; text-align: justify; margin: 3px 0 5px; break-inside: avoid; }
      .paper-ref-num { font-weight: 600; }
      .paper-copyright { font-size: 0.78em; color: #475569; border-top: 1px solid #cbd5e1; padding-top: 8px; margin-top: 14px; }
      .math-box { background: #f8fafc; border-left: 2.5px solid #1d3e8a; padding: 8px 12px; margin: 9px 0; text-align: center; break-inside: avoid; }
      .cite-pill { color: #1d3e8a; font-weight: 600; }
    </style>
  </head>
  <body>
    <div class="paper-body">${htmlBlocks}</div>
    <script>window.onload = () => setTimeout(() => window.print(), 450);</script>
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

  const fontCls = getPaperMirrorFontClass(doc);
  warmFigureCache(doc);
  const fontFamilyCss =
    getDocFontStack(doc) ||
    (fontCls === 'font-serif'
      ? '"Source Serif 4", "Times New Roman", Georgia, serif'
      : '"Inter", "Segoe UI", Arial, sans-serif');

  const blocksByPage = new Map();
  for (const b of doc.blocks || []) {
    const p = b.pdfLayout?.page;
    if (!p) continue;
    if (!blocksByPage.has(p)) blocksByPage.set(p, []);
    blocksByPage.get(p).push(b);
  }

  // A paragraph cut by a column break (joinNext) is printed as ONE paragraph that flows from column to column
  const flowedIds = new Set();
  const joinText = (a, b) => (/[A-Za-zÀ-ỹ]-$/.test(a) ? a.slice(0, -1) + b : `${a} ${b}`).replace(/\s+/g, ' ').trim();
  const mergedForPrint = (list) => {
    const byId = new Map(list.map((x) => [x.id, x]));
    const tails = new Set();
    const out = list.map((b) => {
      const t = b.joinNext ? byId.get(b.joinNext) : null;
      if (!t || typeof b.source !== 'string' || typeof t.source !== 'string' || tails.has(t.id)) return b;
      tails.add(t.id);
      flowedIds.add(b.id);
      return { ...b, source: joinText(b.source, t.source), translated: b.translated && t.translated ? joinText(String(b.translated), String(t.translated)) : b.translated || '' };
    });
    return out.filter((b) => !tails.has(b.id));
  };

  const sheetsHtml = visualPages
    .map((page, idx) => {
      const pBlocks = mergedForPrint((blocksByPage.get(page.pageNum) || []).filter((b) => !page.hiddenBlockIds || !page.hiddenBlockIds.has(b.id)));
      const hasExplicitCols = pBlocks.some((b) => resolveBlockColIndex(b) >= 0);
      let bodyHtml = '';
      if (!hasExplicitCols) {
        bodyHtml = pBlocks
          .map((b) => buildPaperBlockInnerHtml(b, state.glossary, false))
          .filter(Boolean)
          .join('\n');
      } else {
        const bands = new Map();
        for (const blk of pBlocks) {
          const bIdx = blk.pdfLayout?.bandIndex ?? 0;
          const cIdx = resolveBlockColIndex(blk);
          if (!bands.has(bIdx)) bands.set(bIdx, { full: [], cols: new Map(), colCount: 1, colWidthsPct: null });
          const bucket = bands.get(bIdx);
          if (cIdx >= 0) {
            if (!bucket.cols.has(cIdx)) bucket.cols.set(cIdx, []);
            bucket.cols.get(cIdx).push(blk);
            bucket.colCount = Math.max(bucket.colCount, blk.pdfLayout?.colCount || 2, cIdx + 1);
            if (!bucket.colWidthsPct && Array.isArray(blk.pdfLayout?.colWidthsPct)) {
              bucket.colWidthsPct = blk.pdfLayout.colWidthsPct;
            }
          } else {
            bucket.full.push(blk);
          }
        }
        const parts = [];
        for (const bIdx of [...bands.keys()].sort((a, b) => a - b)) {
          const bucket = bands.get(bIdx);
          if (bucket.full.length > 0) {
            const inner = bucket.full.map((b) => buildPaperBlockInnerHtml(b, state.glossary, false)).filter(Boolean).join('\n');
            if (inner) parts.push(`<div class="paper-full-band">${inner}</div>`);
          }
          if (bucket.cols.size > 0) {
            const colCount = Math.max(2, bucket.colCount);
            const gridTpl = buildGridTemplateFromBucket(colCount, bucket.colWidthsPct);
            const colDivs = [];
            let hasAny = false;
            if (colCount === 2 && [...bucket.cols.values()].some((arr) => arr.some((b) => flowedIds.has(b.id)))) {
              const flowHtml = [0, 1]
                .map((c) => (bucket.cols.get(c) || []).map((b) => buildPaperBlockInnerHtml(b, state.glossary, false)).filter(Boolean).join('\n'))
                .join('\n');
              if (flowHtml) parts.push(`<div class="paper-two-col-band paper-flow-band" data-cols="2">${flowHtml}</div>`);
              continue;
            }
            for (let c = 0; c < colCount; c++) {
              const colHtml = (bucket.cols.get(c) || [])
                .map((b) => buildPaperBlockInnerHtml(b, state.glossary, false))
                .filter(Boolean)
                .join('\n');
              if (colHtml) hasAny = true;
              colDivs.push(`<div class="paper-col">${colHtml}</div>`);
            }
            if (hasAny) {
              const bandCls = colCount === 2 ? 'paper-multi-col-band paper-two-col-band' : 'paper-multi-col-band';
              parts.push(`<div class="${bandCls}" data-cols="${colCount}" style="grid-template-columns:${gridTpl}">${colDivs.join('')}</div>`);
            }
          }
        }
        bodyHtml = parts.join('\n');
      }
      const headerHtml = page.headerStripUrl
        ? `<div class="orig-strip"><img src="${page.headerStripUrl}" alt=""></div>`
        : page.runningHeader
        ? `<div class="running-hdr"><span>${escapeHtml(page.runningHeader)}</span><span>Trang ${page.pageNum}/${visualPages.length}</span></div>`
        : '';
      const footerLabel = formatFooterPageLabel(
        page.runningFooterPage,
        doc.targetLang || 'vi',
        page.pageNum,
        visualPages.length
      );
      const breakCls = idx < visualPages.length - 1 ? 'sheet-break' : '';
      const bodyCls = hasExplicitCols ? 'sheet-body has-band-layout' : `sheet-body ${page.isTwoCol ? 'two-col' : ''}`;
      return `
        <section class="print-sheet ${breakCls}" data-page="${page.pageNum}">
          <div class="sheet-inner">
            ${headerHtml}
            <div class="${bodyCls}">${bodyHtml}</div>
            ${page.footerStripUrl ? `<div class="orig-strip"><img src="${page.footerStripUrl}" alt=""></div>` : `<div class="running-ftr"><span>PPP Translate · Bản dịch học thuật chuẩn xuất bản</span><span>${escapeHtml(footerLabel)}</span></div>`}
          </div>
        </section>`;
    })
    .join('\n');

  const firstPage = visualPages[0] || { width: 595, height: 842 };
  const isLandscape = firstPage.width > firstPage.height * 1.05;
  const pageSizeCss = isLandscape ? 'A4 landscape' : 'A4 portrait';
  const sheetWmm = isLandscape ? '297mm' : '210mm';
  const sheetHmm = isLandscape ? '210mm' : '297mm';
  const sheetPadYmm = isLandscape ? '10mm' : '11mm';
  const sheetPadXmm = isLandscape ? '13mm' : '13mm';

  win.document.write(`<!DOCTYPE html>
  <html lang="${printHtmlLang(doc)}" dir="${printHtmlDir(doc)}">
  <head>
    <meta charset="utf-8" />
    <title>${escapeHtml(doc.title)} — Bản dịch chuẩn xuất bản (PPP Translate)</title>
    <link href="https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,600;0,700;1,400&family=Source+Serif+4:ital,wght@0,400;0,600;0,700;1,400&display=swap" rel="stylesheet" />
    <link rel="stylesheet" href="${new URL('vendor/katex/katex.min.css', document.baseURI).href}" />
    <style>
      @page { size: ${pageSizeCss}; margin: 0; }
      * { box-sizing: border-box; font-family: ${fontFamilyCss} !important; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
      body { margin: 0; padding: 0; background: #e5e7eb; color: #141821; font-size: 10pt; line-height: 1.5; }
      .print-sheet {
        --fit-scale: 1;
        width: ${sheetWmm};
        height: ${sheetHmm};
        max-height: ${sheetHmm};
        margin: 12px auto;
        padding: ${sheetPadYmm} ${sheetPadXmm};
        background: #ffffff;
        box-shadow: 0 6px 24px rgba(15,23,42,0.14);
        overflow: hidden;
        position: relative;
        font-size: calc(10pt * var(--fit-scale));
        line-height: calc(1.36 + 0.16 * var(--fit-scale));
      }
      .sheet-inner {
        display: flex;
        flex-direction: column;
        min-height: 100%;
        transform-origin: top left;
      }
      .sheet-body { flex: 1; }
      .sheet-body.has-band-layout { display: flex; flex-direction: column; gap: calc(8px * var(--fit-scale)); }
      .paper-full-band { width: 100%; }
      .paper-multi-col-band,
      .paper-two-col-band { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; align-items: start; }
      .paper-multi-col-band[data-cols="3"] { gap: 12px; }
      .paper-multi-col-band[data-cols="4"],
      .paper-multi-col-band[data-cols="5"],
      .paper-multi-col-band[data-cols="6"] { gap: 8px; }
      .paper-col, .paper-col-left, .paper-col-right { min-width: 0; overflow-wrap: break-word; }
      .paper-flow-band { display: block; column-count: 2; column-gap: 16px; column-fill: balance; }
      .paper-flow-band .paper-heading { break-after: avoid; }
      .paper-multi-col-band[data-cols="3"] .paper-paragraph,
      .paper-multi-col-band[data-cols="3"] .paper-bullet,
      $1text-align: start;.paper-multi-col-band[data-cols="3"] .paper-ref-row { font-size: calc(8.4pt * var(--fit-scale)); line-height: 1.4; $1text-align: start; }
      .paper-multi-col-band[data-cols="4"] .paper-paragraph,
      .paper-multi-col-band[data-cols="4"] .paper-bullet,
      .paper-multi-col-band[data-cols="4"] .paper-ref-row,
      .paper-multi-col-band[data-cols="5"] .paper-paragraph,
      .paper-multi-col-band[data-cols="6"] .paper-paragraph { font-size: calc(7.8pt * var(--fit-scale)); line-height: 1.36; text-align: start; }
      .sheet-body.two-col { column-count: 2; column-gap: 16px; }
      .sheet-body.two-col .paper-masthead,
      .sheet-body.two-col .paper-title,
      .sheet-body.two-col .paper-authors,
      .sheet-body.two-col .paper-affiliation,
      .sheet-body.two-col .paper-table-wrap,
      .sheet-body.two-col .paper-figure-wrap,
      .sheet-body.two-col .paper-copyright { column-span: all; }
      .orig-strip { margin: 0; } .orig-strip img { width: 100%; display: block; }
      .running-hdr { font-size: calc(8pt * var(--fit-scale)); color: #5b6475; border-bottom: 1px solid #e2e8f0; padding-bottom: 4px; margin-bottom: calc(9px * var(--fit-scale)); display: flex; justify-content: space-between; }
      .running-ftr { margin-top: auto; padding-top: calc(7px * var(--fit-scale)); border-top: 1px solid #eef2f7; font-size: calc(8pt * var(--fit-scale)); color: #64748b; display: flex; justify-content: space-between; }
      .paper-masthead { display: flex; justify-content: space-between; align-items: center; gap: 14px; border-bottom: 1.5px solid #cbd5e1; padding-bottom: calc(8px * var(--fit-scale)); margin-bottom: calc(9px * var(--fit-scale)); font-size: calc(8.6pt * var(--fit-scale)); line-height: 1.4; }
      .mast-journal-name { font-weight: 700; font-size: 1.08em; color: #0f172a; }
      .paper-masthead-logo { max-height: calc(44px * var(--fit-scale)); max-width: 150px; object-fit: contain; }
      .paper-section-tag { font-size: calc(8.5pt * var(--fit-scale)); font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; color: #1e293b; border-left: 3px solid #1d3e8a; padding-left: 8px; margin: calc(9px * var(--fit-scale)) 0 calc(4px * var(--fit-scale)); }
      .paper-title { font-size: calc(13.5pt * var(--fit-scale)); font-weight: 700; line-height: 1.26; margin: calc(4px * var(--fit-scale)) 0 calc(7px * var(--fit-scale)); color: #0f172a; }
      .paper-authors { font-size: calc(9.8pt * var(--fit-scale)); font-weight: 700; margin: 2px 0 calc(4px * var(--fit-scale)); }
      .paper-authors sup, .paper-affiliation sup { font-size: 0.72em; vertical-align: super; }
      .paper-affiliation { font-size: calc(8.6pt * var(--fit-scale)); font-style: italic; color: #334155; margin: 1px 0 2px; line-height: 1.38; }
      .paper-affiliation.is-corresponding { font-style: normal; margin: 3px 0 calc(6px * var(--fit-scale)); color: #1e293b; }
      .paper-info-bar { font-size: calc(8.4pt * var(--fit-scale)); color: #334155; background: #f8fafc; border-top: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; padding: 4px 8px; margin: 4px 0 calc(8px * var(--fit-scale)); }
      .paper-heading { font-size: calc(10.6pt * var(--fit-scale)); font-weight: 700; color: #0f172a; margin: calc(9px * var(--fit-scale)) 0 calc(4px * var(--fit-scale)); break-after: avoid; }
      .paper-paragraph { font-size: calc(9.8pt * var(--fit-scale)); line-height: calc(1.36 + 0.16 * var(--fit-scale)); text-align: justify; margin: 0 0 calc(5px * var(--fit-scale)); }
      .paper-paragraph.indented { text-indent: 1.8em; }
      .paper-bullet { display: grid; grid-template-columns: 14px 1fr; gap: 5px; padding-left: 12px; margin: 2px 0 calc(5px * var(--fit-scale)); font-size: calc(9.8pt * var(--fit-scale)); line-height: calc(1.36 + 0.15 * var(--fit-scale)); text-align: justify; }
      .paper-figure-wrap { margin: calc(7px * var(--fit-scale)) 0 calc(4px * var(--fit-scale)); text-align: center; break-inside: avoid; }
      .paper-figure-img { max-width: 96%; max-height: calc(102mm * var(--fit-scale)); width: auto; height: auto; border: 1px solid #e2e8f0; border-radius: 3px; }
      .paper-caption { font-size: calc(8.8pt * var(--fit-scale)); font-weight: 700; text-align: center; margin: 3px 0 calc(7px * var(--fit-scale)); color: #1e293b; }
      .paper-table-wrap { margin: calc(6px * var(--fit-scale)) 0 calc(8px * var(--fit-scale)); break-inside: avoid; }
      .paper-table { width: 100%; border-collapse: collapse; font-size: calc(8.6pt * var(--fit-scale)); line-height: 1.36; }
      .paper-table th, .paper-table td { border: 1px solid #334155; padding: calc(4px * var(--fit-scale)) calc(6px * var(--fit-scale)); text-align: start; vertical-align: top; }
      .paper-table thead th { background: #f1f5f9; font-weight: 700; color: #0f172a; }
      .paper-table tbody tr:nth-child(even) { background: #fafbfc; }
      .paper-note-line { font-size: calc(9.2pt * var(--fit-scale)); line-height: 1.44; text-align: justify; margin: 3px 0; }
      .paper-ref-row { display: grid; grid-template-columns: 30px 1fr; gap: 6px; font-size: calc(8.8pt * var(--fit-scale)); line-height: 1.42; text-align: justify; margin: 2px 0 calc(4px * var(--fit-scale)); break-inside: avoid; }
      .paper-ref-row.no-num { display: block; padding-left: 1.2em; text-indent: -1.2em; }
      .paper-two-col-band .paper-paragraph, .paper-two-col-band .paper-bullet, .paper-two-col-band .paper-ref-row { text-align: start; font-size: calc(9.1pt * var(--fit-scale)); line-height: calc(1.34 + 0.14 * var(--fit-scale)); }
      .paper-ref-num { font-weight: 600; color: #0f172a; }
      .paper-copyright { font-size: calc(7.8pt * var(--fit-scale)); color: #475569; border-top: 1px solid #cbd5e1; padding-top: 6px; margin-top: calc(8px * var(--fit-scale)); text-align: justify; }
      .math-box { background: #f8fafc; border-left: 2.5px solid #1d3e8a; padding: 6px 8px; margin: 6px 0; text-align: center; break-inside: avoid; }
      .cite-pill { display: inline; text-indent: 0; color: #1d3e8a; font-weight: 600; }
      @media print {
        html, body { margin: 0; padding: 0; background: #ffffff; }
        .print-sheet {
          width: ${sheetWmm};
          height: ${sheetHmm};
          max-height: ${sheetHmm};
          margin: 0;
          padding: ${sheetPadYmm} ${sheetPadXmm};
          box-shadow: none;
          overflow: hidden;
          page-break-inside: avoid;
          break-inside: avoid;
        }
        .sheet-break { page-break-after: always; break-after: page; }
        .print-sheet:last-child { page-break-after: auto; break-after: auto; }
      }
    </style>
  </head>
  <body>
    ${sheetsHtml}
    <script>
      function waitImages() {
        const imgs = Array.from(document.images || []);
        return Promise.all(imgs.map((img) => img.complete ? Promise.resolve() : new Promise((r) => { img.onload = r; img.onerror = r; })));
      }
      function fitAllPrintSheets() {
        document.querySelectorAll('.print-sheet').forEach((sheet) => {
          const inner = sheet.querySelector('.sheet-inner');
          if (!inner) return;
          inner.style.transform = '';
          inner.style.width = '';
          sheet.style.setProperty('--fit-scale', '1');
          const cs = getComputedStyle(sheet);
          const availH = Math.max(120, sheet.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0));
          if (inner.scrollHeight <= availH + 1) return;

          // Stage 1: Binary-search clean typography scale so 100% of page N stays on page N
          let lo = 0.66, hi = 1.0, best = lo;
          for (let i = 0; i < 8; i++) {
            const mid = (lo + hi) / 2;
            sheet.style.setProperty('--fit-scale', mid.toFixed(3));
            if (inner.scrollHeight <= availH + 1) { best = mid; lo = mid; }
            else { hi = mid; }
          }
          sheet.style.setProperty('--fit-scale', best.toFixed(3));

          // Stage 2: Exact uniform scale safety net if page is still taller than 1 physical A4 page
          if (inner.scrollHeight > availH + 1) {
            const s = Math.max(0.55, Math.min(1, (availH - 2) / inner.scrollHeight));
            inner.style.transform = 'scale(' + s.toFixed(4) + ')';
            inner.style.width = (100 / s).toFixed(3) + '%';
          }
        });
      }
      window.onload = () => {
        const ready = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
        Promise.all([ready, waitImages()]).then(() => {
          fitAllPrintSheets();
          setTimeout(() => window.print(), 280);
        });
      };
    </script>
  </body>
  </html>`);
  win.document.close();
}

/* Translated PDF: built in the background on this computer and kept, so the export button downloads it at once. */
const pdfExporter = createPdfExporter({
  getPdfBytes: (docId) => api.fetchDocumentPdf(docId),
  composeFigures: composeFiguresForExport,
  serverExport: (doc, opts) => api.exportInPlacePdf(doc, opts)
});

async function composeFiguresForExport(doc) {
  await ensureOriginalPdfLoaded(doc); // the figure pictures are cut from the original pages
  await warmFigureCache(doc);
  const translatedFigures = {};
  for (const b of doc.blocks || []) {
    if (!figureNeedsComposition(b)) continue;
    const composed = figImgCache.get(figureCacheKey(b));
    if (typeof composed === 'string' && composed.startsWith('data:image/')) translatedFigures[b.id] = composed;
  }
  return translatedFigures;
}

const canExportTranslatedPdf = (doc) =>
  Boolean(doc && isPdfDoc(doc) && isDocumentBodyLoaded(doc) && !state.pdfMissingDocs.has(doc.id) && (doc.blocks || []).some((b) => b.pdfLayout?.page && b.translated));

let pdfPrewarmTimer = null;
/** Waits for the document to settle, then builds its translated PDF ahead of the click (skipped on data-saver or very small devices). */
function schedulePdfPrewarm(delayMs = 1500) {
  clearTimeout(pdfPrewarmTimer);
  pdfPrewarmTimer = setTimeout(() => {
    const doc = state.activeDoc;
    if (!canExportTranslatedPdf(doc) || state.translateAbortController) return;
    if (navigator.connection?.saveData || isLowMemoryDevice()) return;
    pdfExporter.prepare(doc, { fontStyle: state.pdfFontOverride }).then(updatePdfMenuHint);
  }, delayMs);
}

/** "Ready" under the PDF menu item once a click would download at once. */
function updatePdfMenuHint() {
  const sub = document.querySelector('#exportPdfInplace .item-sub');
  if (!sub) return;
  const ready = canExportTranslatedPdf(state.activeDoc) && pdfExporter.isReady(state.activeDoc, { fontStyle: state.pdfFontOverride });
  sub.textContent = ready ? 'Đã sẵn sàng — bấm là tải ngay' : 'Chữ dịch đặt đúng chỗ trên file PDF gốc';
}

const PDF_STAGES = {
  load: 'Đang tải bộ tạo PDF (chỉ lần đầu)',
  figures: 'Đang chuẩn bị hình và bảng',
  redact: 'Đang xóa chữ gốc',
  fonts: 'Đang nhúng phông chữ',
  layout: 'Đang dàn chữ',
  draw: 'Đang vẽ chữ',
  save: 'Đang lưu file',
  done: 'Đang lưu file'
};
const pdfExportsRunning = new Set();

async function exportTranslatedPdf(bilingual) {
  const doc = state.activeDoc;
  const options = { bilingual, fontStyle: state.pdfFontOverride };
  if (pdfExportsRunning.has(bilingual)) {
    showToast('PDF đang được tạo, file sẽ tự tải xuống khi xong.');
    return;
  }
  pdfExportsRunning.add(bilingual);
  let progress = null;
  if (!pdfExporter.isReady(doc, options)) {
    progress = document.createElement('div');
    progress.className = 'toast';
    progress.textContent = 'Đang tạo PDF, file sẽ tự tải xuống khi xong...';
    els.toastContainer.appendChild(progress);
  }
  try {
    const file = await pdfExporter.exportPdf(doc, {
      ...options,
      onProgress: (value, stage) => {
        if (!progress) return;
        if (stage === 'server') progress.textContent = 'Trình duyệt không tạo được, đang nhờ máy chủ tạo PDF (chậm hơn)...';
        else progress.textContent = `${PDF_STAGES[stage] || 'Đang tạo PDF'}... ${Math.round((value || 0) * 100)}%`;
      }
    });
    triggerDownload(file.filename, file.blob);
    showToast(`Đã tải xuống ${file.filename}`, 3500);
  } catch (err) {
    showToast(`Lỗi xuất PDF: ${err.message}`, 6000);
  } finally {
    progress?.remove();
    pdfExportsRunning.delete(bilingual);
  }
}

async function handleExport(format) {
  if (!requireAuth('xuất file bản dịch')) return;
  if (!state.activeDoc) return;
  els.exportDropdown.classList.remove('open');

  if (format === 'typst') {
    triggerDownload(`${safeFileStem(state.activeDoc.title, 'PPP_Translate_Paper')}.typ`, generateTypstSource(state.activeDoc, 'ieee'), 'text/plain;charset=utf-8');
    showToast('Đã tải mã nguồn Typst (.typ) — mở trực tiếp tại typst.app');
    return;
  }

  if (format === 'pdf-inplace' || format === 'pdf-bilingual-inplace') {
    await exportTranslatedPdf(format === 'pdf-bilingual-inplace');
    return;
  }

  if (format === 'pdf' || format === 'pdf-2col') {
    const visualPages = state.pdfVisualCache.get(state.activeDoc.id);
    if (visualPages && visualPages.length > 0 && format === 'pdf') {
      exportVisualPdfOriginalStyle(state.activeDoc, visualPages);
      return;
    }
    exportLayoutPreservedPdf(state.activeDoc, format === 'pdf-2col');
    return;
  }

  if (format === 'docx-original') {
    try {
      const buf = await api.getOriginalDocx(state.activeDoc.id);
      if (!buf) {
        showToast('Không còn file .docx gốc trên trình duyệt này — hãy tải lên và dịch lại để dùng chức năng này.');
        return;
      }
      // keep the run formatting only for blocks whose translation was not edited afterwards
      const exportBlocks = state.activeDoc.blocks.map((b) =>
        b.dxTranslated && stripDocxMarks(b.dxTranslated) === b.translated ? { ...b, translated: b.dxTranslated } : b
      );
      const out = await buildTranslatedDocx(buf, exportBlocks, { targetLang: state.activeDoc.targetLang });
      const base = String(state.activeDoc.sourceMeta?.fileName || 'document.docx').replace(/\.docx$/i, '');
      triggerDownload(`${base}_translated.docx`, out.blob);
      showToast(`Đã xuất ${base}_translated.docx giữ nguyên định dạng gốc (${out.replaced}/${out.total} đoạn đã thay bằng bản dịch)`);
    } catch (err) {
      showToast(`Không thể xuất .docx gốc: ${err.message}`);
    }
    return;
  }

  if (format === 'docx' || format === 'bilingual-docx') {
    try {
      // Ensure cropped original PDF figures & journal logo are loaded before building .docx
      if (
        isPdfDoc(state.activeDoc) &&
        !state.pdfVisualCache.has(state.activeDoc.id) &&
        !state.pdfMissingDocs.has(state.activeDoc.id)
      ) {
        showToast('Đang nạp hình ảnh & logo gốc để nhúng vào file Word (.docx)...');
        await ensureOriginalPdfLoaded(state.activeDoc);
      }

      await warmFigureCache(state.activeDoc);
      const docx = await generateAcademicDocx(state.activeDoc, {
        bilingual: format === 'bilingual-docx',
        visualPages: state.pdfVisualCache.get(state.activeDoc.id) || null,
        getAsset: (b) => {
          const a = getBlockAsset(b, state.activeDoc?.id);
          return b.type === 'figure' && a.imageUrl ? { ...a, imageUrl: getTargetFigureUrl(b, a.imageUrl) } : a;
        },
        fontStyleOverride: state.pdfFontOverride,
        fontNameOverride: state.customFont
      });
      triggerDownload(docx.filename, docx.blob || docx.bytes, docx.mime);
      const imgSummary = docx.imageCount > 0 ? ` · ${docx.imageCount} hình ảnh gốc` : '';
      showToast(`Đã xuất file Word chuẩn ${docx.filename} (Font ${docx.fontName}${imgSummary})`);
    } catch (err) {
      showToast(`Lỗi xuất file Word (.docx): ${err.message}`);
    }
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
  renderWorkspacePanes();
  if (mode === 'paste') {
    els.pasteTextarea.focus();
  }
}

function selectDocument(doc) {
  state.speechReader?.stop();
  els.citationTooltip?.classList.add('hidden');
  state.activeDoc = doc;
  trimPdfVisuals();
  state.editingBlockId = null;
  state.showDiff = false;
  state.aiBlockOriginals.clear();
  state.docSearchCache = { key: '', index: null };
  if (els.docSearchInput) els.docSearchInput.value = '';
  if (els.docSearchResults) {
    els.docSearchResults.innerHTML = '';
    els.docSearchResults.classList.add('hidden');
  }
  if (els.docSearchCount) els.docSearchCount.textContent = '';
  renderChatHistory();
  if (isPdfDoc(doc)) state.pdfViewMode = 'visual';
  setInputMode('document');
  renderHistory();
  renderWorkspacePanes();
  if (!isDocumentBodyLoaded(doc)) {
    ensureDocumentLoaded(doc);
  } else {
    if (isPdfDoc(doc)) ensureOriginalPdfLoaded(doc);
    schedulePrefetch(doc);
  }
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
  // short screens fold the settings bar away; starting a translation closes it again so the document has the room
  const setToolbarOpen = (open) => {
    document.querySelector('.main-area')?.classList.toggle('toolbar-open', open);
    $('toolbarToggleBtn')?.setAttribute('aria-expanded', String(open));
  };
  $('toolbarToggleBtn')?.addEventListener('click', () => setToolbarOpen(!document.querySelector('.main-area')?.classList.contains('toolbar-open')));
  $('translateBtn')?.addEventListener('click', () => setToolbarOpen(false));

  els.toggleSidebarBtn.addEventListener('click', () => {
    if (window.innerWidth <= 960) {
      els.appShell.classList.toggle('sidebar-mobile-open');
    } else {
      els.appShell.classList.toggle('sidebar-collapsed');
    }
  });
  els.closeSidebarBtn.addEventListener('click', () => {
    els.appShell.classList.remove('sidebar-mobile-open');
  });
  els.closeActiveDocBtn?.addEventListener('click', () => {
    closeActiveDocument();
  });
  els.brandHomeBtn?.addEventListener('click', () => {
    els.appShell.classList.remove('sidebar-mobile-open');
    if (state.activeDoc || state.inputMode === 'paste') {
      closeActiveDocument();
    }
  });
  els.brandHomeBtn?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      els.brandHomeBtn.click();
    }
  });
  els.sidebarBackdrop.addEventListener('click', () => els.appShell.classList.remove('sidebar-mobile-open'));

  // Search history
  els.historySearchInput.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderHistory();
  });

  // New folder
  els.addFolderBtn.addEventListener('click', async () => {
    if (!requireAuth('tạo thư mục nghiên cứu')) return;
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

  // New Document button -> requires Google login before uploading/importing
  els.newDocBtn.addEventListener('click', () => {
    openUploadModalGuarded();
  });

  // Input mode switcher
  els.modeDocumentBtn.addEventListener('click', () => setInputMode('document'));
  els.modePasteBtn.addEventListener('click', () => {
    if (!requireAuth('dán văn bản trực tiếp để dịch thuật', () => setInputMode('paste'))) return;
    setInputMode('paste');
  });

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
  els.parseAndTranslatePasteBtn.addEventListener('click', () => {
    primeFromUi();
    handleParseAndTranslatePaste();
  });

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
    if (!state.user) initGoogleSignInButton();
    showToast(next === 'dark' ? 'Đã bật Chế độ Tối (Dark Mode)' : 'Đã bật Chế độ Sáng (Light Mode)');
  });

  // Reading typography: the Aa button opens a font panel (all Word fonts + every font installed on this computer)
  const applyCustomFontCss = () => {
    const root = document.documentElement;
    if (state.customFont) {
      root.style.setProperty('--font-custom', fontStackFor(state.customFont, state.customFontCat));
      root.setAttribute('data-custom-font', '1');
    } else {
      root.style.removeProperty('--font-custom');
      root.removeAttribute('data-custom-font');
    }
  };
  applyCustomFontCss();
  const fontPicker = createFontPicker({
    anchor: els.toggleFontBtn,
    getState: () => ({
      custom: state.customFont,
      mode: state.pdfFontOverride || (document.documentElement.getAttribute('data-font') === 'serif' && !state.activeDoc ? 'serif' : 'auto')
    }),
    onSelect: ({ mode, family, category }) => {
      if (mode === 'custom') {
        state.customFont = family;
        state.customFontCat = category;
      } else {
        state.customFont = null;
        state.customFontCat = null;
        state.pdfFontOverride = mode === 'auto' ? null : mode;
        if (mode === 'serif' || mode === 'sans') document.documentElement.setAttribute('data-font', mode);
      }
      try {
        if (state.customFont) {
          localStorage.setItem('ppp-font', state.customFont);
          localStorage.setItem('ppp-font-cat', state.customFontCat || '');
        } else {
          localStorage.removeItem('ppp-font');
          localStorage.removeItem('ppp-font-cat');
        }
      } catch { /* private mode */ }
      applyCustomFontCss();
      renderWorkspacePanes();
      schedulePdfPrewarm();
      showToast(
        family
          ? `Phông chữ: ${family} (dùng cho bản xem, bản in và file Word)`
          : mode === 'serif'
            ? 'Phông Serif học thuật (Times New Roman)'
            : mode === 'sans'
              ? 'Phông Sans-serif hiện đại (Arial)'
              : 'Phông chữ: theo bản gốc của tài liệu'
      );
    }
  });
  els.toggleFontBtn.setAttribute('aria-haspopup', 'dialog');
  els.toggleFontBtn.title = 'Chọn phông chữ (toàn bộ phông Word)';
  els.toggleFontBtn.addEventListener('click', () => fontPicker.toggle());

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
    state.srcLangTouched = true;
    state.tgtLangTouched = true;
    const src = els.sourceLangSelect.value;
    const trg = els.targetLangSelect.value;
    if (src === 'auto') {
      els.sourceLangSelect.value = trg;
      els.targetLangSelect.value = trg === 'en' ? 'vi' : 'en';
    } else {
      els.sourceLangSelect.value = trg;
      els.targetLangSelect.value = src;
    }
    // selecting languages never translates by itself: only the "Dịch tài liệu" button does
  });

  els.translateBtn.addEventListener('click', () => {
    // the browser translator may need its one-time download, which only a click may start: it backs up the cloud
    primeFromUi();
    translateActiveDocument(true);
  });
  els.targetLangSelect.addEventListener('change', () => {
    state.tgtLangTouched = true;
  });
  els.sourceLangSelect.addEventListener('change', () => {
    state.srcLangTouched = true;
  });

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
    const dxItem = document.getElementById('exportDocxOriginal');
    if (dxItem) dxItem.hidden = !state.activeDoc?.sourceMeta?.inplaceDocx;
    const isPdf = Boolean(state.activeDoc && isPdfDoc(state.activeDoc));
    const pdfInplaceItem = document.getElementById('exportPdfInplace');
    const pdfBiInplaceItem = document.getElementById('exportPdfBilingualInplace');
    if (pdfInplaceItem) pdfInplaceItem.hidden = !isPdf;
    if (pdfBiInplaceItem) pdfBiInplaceItem.hidden = !isPdf;
    els.exportDropdown.classList.toggle('open');
    if (isPdf) {
      updatePdfMenuHint();
      schedulePdfPrewarm(0);
    }
  });
  document.addEventListener('click', () => els.exportDropdown.classList.remove('open'));
  els.exportMenu.querySelectorAll('[data-export]').forEach((btn) => {
    btn.addEventListener('click', () => handleExport(btn.dataset.export));
  });

  // Upload modal & Drag-and-drop (strictly gated by login)
  els.closeUploadModalBtn.addEventListener('click', () => els.uploadModal.classList.add('hidden'));
  els.uploadModal.addEventListener('click', (e) => {
    if (e.target === els.uploadModal) els.uploadModal.classList.add('hidden');
  });

  const layoutAiSelect = document.getElementById('layoutAiSelect');
  if (layoutAiSelect) {
    layoutAiSelect.value = getLayoutAiMode();
    layoutAiSelect.addEventListener('change', () => setLayoutAiMode(layoutAiSelect.value));
  }

  els.modalDropzone.addEventListener('click', () => {
    if (!requireAuth('chọn tài liệu từ máy tính để dịch', () => openUploadModalGuarded())) return;
    primeFromUi();
    els.fileInput.click();
  });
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

  // Paper search
  els.paperSearchForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    runPaperSearch(1);
  });
  els.paperSearchSort?.addEventListener('change', () => paperSearchState.q && runPaperSearch(1));
  els.paperSearchOa?.addEventListener('change', () => paperSearchState.q && runPaperSearch(1));
  els.paperResults?.addEventListener('click', (e) => {
    if (e.target.closest('[data-act]')) primeFromUi();
    onPaperResultsClick(e);
  });

  // URL import (arXiv / DOI)
  els.urlImportForm.addEventListener('submit', (e) => {
    e.preventDefault();
    primeFromUi();
    handleUrlImport(els.paperUrlInput.value);
  });

  // AI Summary Drawer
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

  // Mobile/Tablet Pane Tabs + Orientation/Resize sync (iOS, Android, iPadOS)
  els.mobilePaneTabs.querySelectorAll('.pane-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      setMobilePaneView(tab.dataset.pane);
    });
  });
  window.addEventListener('resize', () => {
    updateCloseDocButtonState();
    syncMobilePaneVisibility();
  });
  window.addEventListener('orientationchange', () => {
    setTimeout(() => {
      updateCloseDocButtonState();
      syncMobilePaneVisibility();
    }, 150);
  });
}

function updateApiKeyUi(serverLiveConfigured = false) {
  if (els.engineStatusText) {
    els.engineStatusText.textContent = serverLiveConfigured
      ? 'PPP Gemini AI · Đã kích hoạt'
      : 'PPP AI Engine · Sẵn sàng';
  }
}

/**
 * Default language pair for a freshly uploaded document: any language other than Vietnamese -> Vietnamese,
 * Vietnamese -> English. Whatever the user already picked by hand in the toolbar is respected.
 */
function applyAutoLanguages(blocks) {
  const det = detectLanguageFromBlocks(blocks);
  if (!state.srcLangTouched && det) els.sourceLangSelect.value = det;
  const src = els.sourceLangSelect.value;
  if (!state.tgtLangTouched) els.targetLangSelect.value = src === 'vi' ? 'en' : 'vi';
  const label = (code) => (LANGUAGES_19.find((l) => l.code === code)?.label || code).split(' (')[0];
  const srcLabel = src === 'auto' ? 'tự động' : label(src);
  showToast(`Ngôn ngữ: ${srcLabel} → ${label(els.targetLangSelect.value)} (bạn có thể đổi ở thanh công cụ rồi dịch lại)`);
}

function resetLangTouched() {
  state.srcLangTouched = false;
  state.tgtLangTouched = false;
}

function populate19Languages() {
  els.sourceLangSelect.innerHTML =
    `<option value="auto">Tự động nhận diện (19+ ngôn ngữ)</option>` +
    LANGUAGES_19.map((l) => `<option value="${l.code}">${escapeHtml(l.label)}</option>`).join('');
  els.targetLangSelect.innerHTML = LANGUAGES_19.map(
    (l) => `<option value="${l.code}">${escapeHtml(l.label)}</option>`
  ).join('');
}

function populateAcademicDomains() {
  const html = buildDomainOptgroupsHtml(escapeHtml);
  if (els.domainSelect) {
    els.domainSelect.innerHTML = html;
    els.domainSelect.value = 'general';
  }
  if (els.glossaryDomainSelect) {
    els.glossaryDomainSelect.innerHTML = html;
    els.glossaryDomainSelect.value = 'general';
  }
}

function refreshQualityAuditBadge() {
  if (!els.openAuditBtn) return;
  const audit = state.activeDoc ? runQualityAudit(state.activeDoc, state.glossary) : null;
  // nothing open, or nothing checkable yet: no score to show
  if (!audit || !audit.totalChecks) {
    els.openAuditBtn.classList.remove('has-warn', 'has-error');
    els.auditBadgeText.textContent = 'Kiểm tra';
    return audit;
  }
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
    if (!requireAuth('kiểm tra chất lượng bản dịch (PPP Check)')) return;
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
  els.runGrammarFixBtn?.addEventListener('click', async () => {
    if (!requireAuth('kiểm tra & sửa ngữ pháp (LanguageTool + Vale)')) return;
    if (!state.activeDoc) return;
    if (!isDocumentBodyLoaded(state.activeDoc)) await ensureDocumentLoaded(state.activeDoc);
    try {
      els.runGrammarFixBtn.disabled = true;
      els.runGrammarFixBtn.textContent = 'Đang kiểm tra LanguageTool + Vale...';
      const slim = (state.activeDoc.blocks || []).map((b) => ({
        id: b.id,
        type: b.type,
        source: typeof b.source === 'string' ? b.source : '',
        translated: typeof b.translated === 'string' ? b.translated : ''
      }));
      const res = await api.checkGrammar({
        blocks: slim,
        targetLang: state.activeDoc.targetLang || els.targetLangSelect.value || 'vi'
      });
      const fixes = Array.isArray(res?.fixes) ? res.fixes : [];
      // the free LanguageTool server only takes part of a long document: say how far it got
      const ltNote = res?.ltCheckedBlocks < res?.checkedBlocks ? ` LanguageTool soát được ${res.ltCheckedBlocks}/${res.checkedBlocks} đoạn (giới hạn của dịch vụ miễn phí).` : '';
      if (!fixes.length) {
        showToast(`Đã rà soát ${res?.checkedBlocks || 0} đoạn (${res?.engine || 'Vale'}), không thấy lỗi cần sửa.${ltNote}`, 5200);
        return;
      }
      const fixMap = new Map(fixes.map((f) => [f.id, f.fixed]));
      let applied = 0;
      for (const b of state.activeDoc.blocks || []) {
        if (fixMap.has(b.id) && fixMap.get(b.id) !== b.translated) {
          if (!state.aiBlockOriginals.has(b.id)) state.aiBlockOriginals.set(b.id, b.translated);
          b.translated = fixMap.get(b.id);
          b.edited = true;
          applied++;
        }
      }
      if (applied > 0) {
        await persistActiveDocument();
        renderWorkspacePanes();
        renderAuditDrawer();
        showToast(`Đã chuẩn hóa ${applied} đoạn (${res.issueCount ?? res.issues?.length ?? applied} lỗi ngữ pháp/văn phong · ${res.engine})! Bấm "So sánh sửa" để xem Diff.${ltNote}`, 5200);
      }
    } catch (err) {
      showToast(`Lỗi kiểm tra ngữ pháp: ${err.message}`);
    } finally {
      els.runGrammarFixBtn.disabled = false;
      els.runGrammarFixBtn.textContent = 'Sửa ngữ pháp & văn phong (LanguageTool + Vale)';
    }
  });
}

/* ==========================================================================
   MANDATORY LOGIN GATE & 24-HOUR SESSION LIFECYCLE MANAGEMENT
   ========================================================================== */
function isSessionActive() {
  if (!state.user) return false;
  if (state.sessionExpiresAt && Date.now() >= state.sessionExpiresAt) {
    return false;
  }
  return true;
}

function formatRemainingSession(ms) {
  const safeMs = Math.max(0, ms);
  const totalMins = Math.ceil(safeMs / 60000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hrs > 0) return `Phiên còn ${hrs}g ${String(mins).padStart(2, '0')}p`;
  if (mins > 0) return `Phiên còn ${mins} phút`;
  return 'Sắp hết phiên...';
}

function updateSessionCountdownUi() {
  if (!state.user || !state.sessionExpiresAt) {
    if (els.authSessionTimer) els.authSessionTimer.textContent = '';
    return;
  }
  const remaining = state.sessionExpiresAt - Date.now();
  if (remaining <= 0) {
    handleSessionExpired();
    return;
  }
  if (els.authSessionTimer) {
    els.authSessionTimer.textContent = formatRemainingSession(remaining);
    els.authSessionTimer.classList.toggle('expiring-soon', remaining < 60 * 60 * 1000);
  }
}

function clearSessionTimers() {
  if (state.sessionTimerId) {
    clearTimeout(state.sessionTimerId);
    state.sessionTimerId = null;
  }
  if (state.sessionIntervalId) {
    clearInterval(state.sessionIntervalId);
    state.sessionIntervalId = null;
  }
}

function scheduleSessionExpiryWatcher() {
  clearSessionTimers();
  if (!state.user || !state.sessionExpiresAt) return;

  const remaining = state.sessionExpiresAt - Date.now();
  if (remaining <= 0) {
    handleSessionExpired();
    return;
  }

  try {
    localStorage.setItem(SESSION_EXP_STORAGE_KEY, String(state.sessionExpiresAt));
  } catch {
    // ignore
  }

  updateSessionCountdownUi();

  // Exact timer firing right when the 24-hour window expires (capped safely below 32-bit setTimeout max)
  const delay = Math.min(remaining + 250, 2147483000);
  state.sessionTimerId = setTimeout(() => {
    if (state.user && state.sessionExpiresAt && Date.now() >= state.sessionExpiresAt) {
      handleSessionExpired();
    } else {
      scheduleSessionExpiryWatcher();
    }
  }, delay);

  // Periodic check every 30s (also updates countdown badge & catches system sleep/wake)
  state.sessionIntervalId = setInterval(() => {
    if (state.user && state.sessionExpiresAt && Date.now() >= state.sessionExpiresAt) {
      handleSessionExpired();
    } else {
      updateSessionCountdownUi();
    }
  }, 30000);
}

let sessionExpiryInProgress = false;

async function handleSessionExpired(customMessage = '') {
  if (sessionExpiryInProgress) return;
  sessionExpiryInProgress = true;
  clearSessionTimers();

  try {
    localStorage.removeItem(SESSION_EXP_STORAGE_KEY);
    clearSavedSessionToken();
  } catch {
    // ignore
  }

  state.user = null;
  state.sessionExpiresAt = null;
  state.activeDoc = null;
  state.documents = [];
  state.glossary = [];
  state.folders = [{ id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true }];
  state.pdfVisualCache.clear();
  state.pdfAssetCache.clear();
  state.pdfLoadingDocs.clear();
  state.pdfMissingDocs.clear();
  state.editingBlockId = null;
  state.inputMode = 'document';

  els.uploadModal?.classList.add('hidden');
  els.summaryDrawer?.classList.add('hidden');
  els.glossaryDrawer?.classList.add('hidden');
  els.auditDrawer?.classList.add('hidden');
  els.pdfLoadingOverlay?.classList.add('hidden');

  try {
    await api.logout();
  } catch {
    // ignore
  }

  renderAuthUi();
  renderAll();
  openAuthGateModal(
    'expired',
    customMessage ||
      'Phiên đăng nhập 24 giờ của bạn đã hết hạn. Vui lòng đăng nhập lại bằng tài khoản Google để tiếp tục đưa bài lên và dịch thuật.'
  );
  showToast('Phiên đăng nhập 24 giờ đã hết hạn — vui lòng đăng nhập lại', 4200);

  setTimeout(() => {
    sessionExpiryInProgress = false;
  }, 600);
}

function openAuthGateModal(mode = 'required', customMessage = '') {
  if (!els.authGateModal) return;
  const isExpired = mode === 'expired';
  els.authExpiredBanner?.classList.toggle('hidden', !isExpired);
  if (els.authGateTitle) {
    els.authGateTitle.textContent = isExpired
      ? 'Phiên đăng nhập đã hết hạn'
      : 'Đăng nhập để bắt đầu dịch thuật';
  }
  if (els.authGateSubtitle) {
    els.authGateSubtitle.textContent = isExpired
      ? 'Phiên 24 giờ đã kết thúc · Vui lòng đăng nhập lại để tiếp tục'
      : 'Xác thực bằng tài khoản Google · Duy trì phiên làm việc 24 giờ';
  }
  if (els.authGateMessage) {
    els.authGateMessage.textContent =
      customMessage ||
      (isExpired
        ? 'Phiên đăng nhập 24 giờ của bạn đã hết hạn. Hãy nhấn đăng nhập lại bằng Google bên dưới để tiếp tục sử dụng và xem lại toàn bộ lịch sử tài liệu của bạn.'
        : 'Hệ thống yêu cầu đăng nhập tài khoản Google trước khi đưa bài lên (PDF, DOCX, LaTeX, arXiv/DOI hoặc dán văn bản) để dịch thuật và lưu lịch sử bản dịch của riêng bạn.');
  }
  els.authGateModal.classList.remove('hidden');
  initGoogleSignInButton();
}

function closeAuthGateModal() {
  els.authGateModal?.classList.add('hidden');
}

function requireAuth(actionLabel = 'đưa bài lên và dịch thuật', onAuthed = null) {
  if (state.user && state.sessionExpiresAt && Date.now() >= state.sessionExpiresAt) {
    state.pendingAuthAction = onAuthed || null;
    handleSessionExpired();
    return false;
  }
  if (isSessionActive()) return true;

  state.pendingAuthAction = onAuthed || null;
  openAuthGateModal(
    'required',
    `Vui lòng đăng nhập bằng tài khoản Google để ${actionLabel}. Phiên đăng nhập thành công sẽ được duy trì liên tục trong 24 giờ.`
  );
  return false;
}

function openUploadModalGuarded(focusUrl = false) {
  const openFn = () => {
    els.uploadModal.classList.remove('hidden');
    if (focusUrl) {
      setTimeout(() => els.paperUrlInput?.focus(), 80);
    }
  };
  if (!requireAuth('tải bài báo lên và dịch thuật', openFn)) return;
  openFn();
}

function renderAuthUi() {
  syncAdminButton(state.user);
  if (state.user) {
    els.authSignedOutBox.classList.add('hidden');
    els.authSignedInBox.classList.remove('hidden');
    els.authUserName.textContent = state.user.name || 'Người dùng Google';
    els.authUserEmail.textContent = state.user.email || '';
    els.authUserAvatar.src = state.user.picture || '';
    els.authUserAvatar.style.display = state.user.picture ? 'block' : 'none';
    updateSessionCountdownUi();
  } else {
    els.authSignedInBox.classList.add('hidden');
    els.authSignedOutBox.classList.remove('hidden');
    initGoogleSignInButton();
  }
}

let gisInitialized = false;

function initGoogleSignInButton() {
  if (!state.googleClientId) return;

  const tryRender = () => {
    if (!window.google?.accounts?.id) return false;
    if (!gisInitialized) {
      window.google.accounts.id.initialize({
        client_id: state.googleClientId,
        callback: async (response) => {
          if (!response?.credential) return;
          try {
            const res = await api.loginWithGoogle(response.credential);
            state.user = res.user;
            state.sessionExpiresAt = res.sessionExpiresAt || Date.now() + DEFAULT_SESSION_TTL_MS;
            closeAuthGateModal();
            await reloadWorkspaceState();
            showToast(`Xin chào ${res.user.name}! Phiên đăng nhập có hiệu lực trong 24 giờ.`);
            const pending = state.pendingAuthAction;
            state.pendingAuthAction = null;
            if (typeof pending === 'function') {
              pending();
            }
          } catch (err) {
            showToast(`Đăng nhập Google thất bại: ${err.message}`);
          }
        }
      });
      gisInitialized = true;
    }

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const baseOpts = {
      type: 'standard',
      theme: isDark ? 'filled_black' : 'outline',
      text: 'signin_with',
      shape: 'rectangular',
      locale: 'vi'
    };

    if (els.googleSignInSlot) {
      els.googleSignInSlot.innerHTML = '';
      window.google.accounts.id.renderButton(els.googleSignInSlot, {
        ...baseOpts,
        size: 'medium',
        width: 224
      });
    }

    if (els.authGateGoogleSlot) {
      els.authGateGoogleSlot.innerHTML = '';
      window.google.accounts.id.renderButton(els.authGateGoogleSlot, {
        ...baseOpts,
        size: 'large',
        width: 290
      });
    }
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
      clearSessionTimers();
      try {
        localStorage.removeItem(SESSION_EXP_STORAGE_KEY);
      } catch {
        // ignore
      }
      await api.logout();
      if (window.google?.accounts?.id) {
        window.google.accounts.id.disableAutoSelect();
      }
      state.user = null;
      state.sessionExpiresAt = null;
      state.pendingAuthAction = null;
      state.pdfVisualCache.clear();
      state.pdfAssetCache.clear();
      await reloadWorkspaceState();
      showToast('Đã đăng xuất tài khoản Google');
    } catch (err) {
      showToast(`Lỗi đăng xuất: ${err.message}`);
    }
  });

  els.closeAuthGateBtn?.addEventListener('click', closeAuthGateModal);
  els.authGateModal?.addEventListener('click', (e) => {
    if (e.target === els.authGateModal) closeAuthGateModal();
  });

  // Listen to backend/localEngine HTTP 401 auth events
  window.addEventListener('ppp:auth-required', (e) => {
    const detail = e?.detail || {};
    if (detail.expired) {
      handleSessionExpired(detail.message);
    } else {
      openAuthGateModal('required', detail.message);
    }
  });

  // Immediately verify 24h expiry whenever user returns to the tab or wakes laptop from sleep
  const checkExpiryOnWake = () => {
    if (state.user && state.sessionExpiresAt && Date.now() >= state.sessionExpiresAt) {
      handleSessionExpired();
    } else if (state.user) {
      updateSessionCountdownUi();
    }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkExpiryOnWake();
  });
  window.addEventListener('focus', checkExpiryOnWake);
}

async function reloadWorkspaceState() {
  const data = await api.getState();
  state.user = data.user || null;
  state.sessionExpiresAt = data.user ? (data.sessionExpiresAt || Date.now() + DEFAULT_SESSION_TTL_MS) : null;
  state.storageEngine = data.storage?.engine || 'local-json';
  state.storageDb = data.storage?.database || 'local';
  state.googleClientId = data.googleClientId || state.googleClientId;
  state.folders = data.folders || [];
  state.documents = data.documents || [];
  state.glossary = data.glossary || [];
  state.activeFolderId = 'all';
  state.activeDoc = state.documents[0] || null;

  // Detect whether a previous 24-hour session expired while the browser was closed or cookie evicted
  let hadPreviouslyExpiredSession = Boolean(data.sessionExpired);
  if (!state.user) {
    clearSessionTimers();
    try {
      const lastExp = Number(localStorage.getItem(SESSION_EXP_STORAGE_KEY) || 0);
      if (lastExp > 0 && Date.now() >= lastExp) {
        hadPreviouslyExpiredSession = true;
      }
      if (lastExp > 0) localStorage.removeItem(SESSION_EXP_STORAGE_KEY);
    } catch {
      // ignore
    }
  } else {
    scheduleSessionExpiryWatcher();
  }

  setSaveStatus('saved');
  updateApiKeyUi(Boolean(data.liveLlmConfigured));
  renderAuthUi();
  if (state.activeDoc && isPdfDoc(state.activeDoc)) {
    state.pdfViewMode = 'visual';
  }
  renderAll();
  if (state.activeDoc) {
    if (!isDocumentBodyLoaded(state.activeDoc)) {
      ensureDocumentLoaded(state.activeDoc);
    } else if (isPdfDoc(state.activeDoc)) {
      ensureOriginalPdfLoaded(state.activeDoc);
    }
  }

  if (hadPreviouslyExpiredSession) {
    openAuthGateModal(
      'expired',
      'Phiên đăng nhập 24 giờ trước đó của bạn đã hết hạn. Vui lòng đăng nhập lại bằng Google để tiếp tục dịch thuật.'
    );
  }
}

function setupHero3dInteractions() {
  els.heroUploadBtn?.addEventListener('click', () => openUploadModalGuarded(false));
  els.tileUploadPdf?.addEventListener('click', () => openUploadModalGuarded(false));
  els.tileImportLink?.addEventListener('click', () => openUploadModalGuarded(true));
  els.heroPasteBtn?.addEventListener('click', () => {
    if (!requireAuth('dán văn bản trực tiếp để dịch thuật', () => setInputMode('paste'))) return;
    setInputMode('paste');
  });
  els.tilePasteDirect?.addEventListener('click', () => {
    if (!requireAuth('dán văn bản trực tiếp để dịch thuật', () => setInputMode('paste'))) return;
    setInputMode('paste');
  });

  // Subtle interactive 3D perspective tilt on the studio hero card
  if (els.hero3dFrame && els.hero3dCard) {
    els.hero3dFrame.addEventListener('mousemove', (e) => {
      const rect = els.hero3dFrame.getBoundingClientRect();
      const x = (e.clientX - rect.left) / rect.width - 0.5;
      const y = (e.clientY - rect.top) / rect.height - 0.5;
      els.hero3dCard.style.animation = 'none';
      els.hero3dCard.style.transform = `rotateY(${(x * 11).toFixed(2)}deg) rotateX(${(-y * 9).toFixed(2)}deg) translateY(-4px)`;
    });
    els.hero3dFrame.addEventListener('mouseleave', () => {
      els.hero3dCard.style.transform = '';
      els.hero3dCard.style.animation = '';
    });
  }
}

/* ==========================================================================
   4-PILLAR CONTROLLERS:
   1. Reflection & Offline Browser NMT (Transformers.js ONNX, 0 quota)
   2. Interactive Citations ([n] Hover/Click Tooltip + APA/IEEE/BibTeX Modal)
   3. Sub-ms Full-Text Search (FlexSearch/BM25) + Chat with Paper (RAG + ONNX Rerank)
   4. 3-Mode Bilingual View Switch, Word-Level Revision Diff & Read-Aloud TTS
   ========================================================================== */
function showActionToast(msg, btnLabel, onClick, duration = 7000) {
  const el = document.createElement('div');
  el.className = 'toast';
  const span = document.createElement('span');
  span.textContent = msg;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-action-btn';
  btn.textContent = btnLabel;
  btn.addEventListener('click', () => {
    el.remove();
    onClick?.();
  });
  el.append(span, btn);
  els.toastContainer.appendChild(el);
  setTimeout(() => {
    if (!el.isConnected) return;
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, duration);
}

function updateDiffToggleVisibility() {
  if (!els.toggleDiffBtn) return;
  const doc = state.activeDoc;
  const hasEditedDiff = Boolean(
    doc && (doc.blocks || []).some((b) => b.edited && state.aiBlockOriginals.has(b.id))
  );
  els.toggleDiffBtn.classList.toggle('hidden', !hasEditedDiff);
  els.toggleDiffBtn.classList.toggle('active', hasEditedDiff && state.showDiff);
  if (!hasEditedDiff && state.showDiff) state.showDiff = false;
}

function getActiveDocSearchIndex() {
  const doc = state.activeDoc;
  if (!doc || !Array.isArray(doc.blocks)) return null;
  const key = `${doc.id}:${doc.blocks.length}:${doc.updatedAt || ''}`;
  if (state.docSearchCache.key === key && state.docSearchCache.index) {
    return state.docSearchCache.index;
  }
  const idx = buildDocSearchIndex(doc);
  state.docSearchCache = { key, index: idx };
  return idx;
}

function scrollToBlockOrPage(blockId, pageNum = null) {
  let targetEl = null;
  if (blockId) {
    targetEl =
      els.targetPane.querySelector(`.paper-block[data-block-id="${blockId}"], .doc-block[data-block-id="${blockId}"]`) ||
      els.sourcePane.querySelector(`.doc-block[data-block-id="${blockId}"]`);
  }
  if (!targetEl && pageNum) {
    targetEl =
      els.targetPane.querySelector(`.paper-mirror-sheet[data-page-num="${pageNum}"]`) ||
      els.sourcePane.querySelector(`.pdf-page-sheet[data-page-num="${pageNum}"]`);
  }
  if (targetEl) {
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    targetEl.classList.add('paired-hover');
    setTimeout(() => targetEl.classList.remove('paired-hover'), 1600);
  }
}

async function runOfflineBrowserTranslation() {
  if (!state.activeDoc) {
    showToast('Vui lòng mở một tài liệu trước khi dịch cục bộ.');
    return;
  }
  const chosenSrc = els.sourceLangSelect.value || state.activeDoc.sourceLang || 'en';
  const tgtLang = els.targetLangSelect.value || state.activeDoc.targetLang || 'vi';
  primeDeviceTranslator(chosenSrc, tgtLang); // still inside the click
  if (!isDocumentBodyLoaded(state.activeDoc)) await ensureDocumentLoaded(state.activeDoc);
  const srcLang = chosenSrc === 'auto' ? detectLanguageFromBlocks(state.activeDoc.blocks) || 'en' : chosenSrc;
  // Chrome / Edge ship their own translator: better than the small downloaded model, and nothing to fetch from us
  if (deviceTranslatorSupported() && (await deviceAvailability(srcLang, tgtLang)) !== 'unavailable') {
    await runDeviceTranslation(state.activeDoc, srcLang, tgtLang);
    return;
  }
  const modelId = getOfflineTranslationModel(srcLang, tgtLang);
  if (!modelId) {
    showToast(`AI cục bộ hiện hỗ trợ Anh ↔ Việt/Trung/Pháp/Đức/Nhật/Tây Ban Nha/Nga (chưa có cặp ${srcLang.toUpperCase()}→${tgtLang.toUpperCase()}).`, 4800);
    return;
  }

  try {
    if (els.offlineTranslateBtn) els.offlineTranslateBtn.disabled = true;
    await runHeavyLoader(
      'Dịch ngoại tuyến 100% trên trình duyệt (ONNX AI)',
      '0 tốn quota API · Bảo mật dữ liệu trên máy của bạn',
      async () => {
        const translated = await translateBlocksLocallyInBrowser(state.activeDoc.blocks, {
          sourceLang: srcLang,
          targetLang: tgtLang,
          onProgress: (done, total, msg) => {
            const pct = total > 0 ? Math.min(96, Math.round(10 + (done / total) * 86)) : 18;
            setLoaderProgress(pct, msg);
          }
        });
        state.activeDoc.sourceLang = srcLang;
        state.activeDoc.targetLang = tgtLang;
        state.activeDoc.blocks = translated;
        state.aiBlockOriginals.clear();
        await persistActiveDocument();
        renderWorkspacePanes();
      }
    );
    showToast('Đã hoàn tất dịch cục bộ trên trình duyệt (0 tốn lượt dịch)!', 4200);
  } catch (err) {
    showToast(`Không thể chạy AI cục bộ: ${err.message}`, 5200);
  } finally {
    if (els.offlineTranslateBtn) els.offlineTranslateBtn.disabled = false;
  }
}

function renderChatHistory() {
  if (!els.chatMessages) return;
  const docId = state.activeDoc?.id || '';
  const history = state.chatHistoryByDoc.get(docId) || [];
  if (!history.length) {
    els.chatMessages.innerHTML = `<div class="chat-empty-hint">Đặt câu hỏi bất kỳ về bài báo đang mở — hệ thống sẽ tìm đúng đoạn liên quan và trả lời kèm số trang <code>[Trang X]</code> có thể nhấp để cuộn tới ngay.</div>`;
    return;
  }
  els.chatMessages.innerHTML = '';
  for (const m of history) {
    const div = document.createElement('div');
    div.className = `chat-bubble ${m.role === 'user' ? 'chat-bubble-user' : 'chat-bubble-ai'}`;
    if (m.role === 'user') {
      div.textContent = m.text;
    } else {
      const safe = escapeHtml(m.text).replace(
        /\[Trang\s+(\d+)\]/gi,
        '<button type="button" class="chat-page-jump" data-jump-page="$1">[Trang $1]</button>'
      );
      div.innerHTML = safe;
    }
    els.chatMessages.appendChild(div);
  }
  els.chatMessages.scrollTop = els.chatMessages.scrollHeight;
}

async function askPaperQuestion(rawQuestion) {
  const question = String(rawQuestion || '').trim();
  if (!question) return;
  if (!state.activeDoc) {
    showToast('Vui lòng mở một bài báo trước khi hỏi đáp.');
    return;
  }
  if (!requireAuth('hỏi đáp AI với bài báo')) return;
  if (!isDocumentBodyLoaded(state.activeDoc)) await ensureDocumentLoaded(state.activeDoc);

  const docId = state.activeDoc.id;
  const history = state.chatHistoryByDoc.get(docId) || [];
  history.push({ role: 'user', text: question });
  history.push({ role: 'ai', text: 'Đang tra cứu các đoạn liên quan trong bài báo...' });
  state.chatHistoryByDoc.set(docId, history);
  renderChatHistory();

  try {
    if (els.chatSendBtn) els.chatSendBtn.disabled = true;
    const index = getActiveDocSearchIndex();
    let reranker = null;
    if (els.semanticRagToggle?.checked) {
      try {
        if (els.semanticRagStatus) els.semanticRagStatus.classList.remove('hidden');
        reranker = state.semanticReranker || await getBrowserSemanticReranker((st) => {
          if (els.semanticRagStatus) els.semanticRagStatus.textContent = st;
        });
        state.semanticReranker = reranker;
      } catch (err) {
        if (els.semanticRagStatus) els.semanticRagStatus.textContent = 'Đang dùng BM25 tốc độ cao (không nạp được ONNX).';
      }
    }
    const passages = await retrieveRagPassages(index, question, { semanticReranker: reranker, topK: 8 });
    const res = await api.chatPaper({
      question,
      passages,
      docMeta: {
        title: state.activeDoc.title,
        domain: state.activeDoc.domain,
        targetLang: state.activeDoc.targetLang
      }
    });
    history[history.length - 1] = {
      role: 'ai',
      text: res?.answer || 'Không có câu trả lời cho câu hỏi này.'
    };
  } catch (err) {
    history[history.length - 1] = {
      role: 'ai',
      text: `Không thể trả lời lúc này: ${err.message}`
    };
  } finally {
    if (els.chatSendBtn) els.chatSendBtn.disabled = false;
    renderChatHistory();
  }
}

async function openCitationModal() {
  if (!state.activeDoc) {
    showToast('Vui lòng mở một bài báo để trích dẫn.');
    return;
  }
  if (!isDocumentBodyLoaded(state.activeDoc)) await ensureDocumentLoaded(state.activeDoc);

  const baseMeta = extractDocumentCitationMeta(state.activeDoc);
  state.citationFormats = formatAllCitations(baseMeta);
  state.activeCiteFormat = 'apa';

  const renderCiteTab = () => {
    if (!els.citationOutput || !state.citationFormats) return;
    els.citationOutput.textContent = state.citationFormats[state.activeCiteFormat] || '';
    els.citeFormatTabs?.querySelectorAll('.cite-tab').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.citeFmt === state.activeCiteFormat);
    });
  };

  renderCiteTab();
  if (els.citeEnrichStatus) {
    els.citeEnrichStatus.textContent = baseMeta.doi
      ? `Phát hiện DOI ${baseMeta.doi} — đang chuẩn hóa thêm dữ liệu từ Crossref...`
      : 'Trích xuất trực tiếp từ siêu dữ liệu tiêu đề, tác giả và tạp chí của bài báo';
  }
  els.citationModal?.classList.remove('hidden');

  if (baseMeta.doi) {
    const enriched = await enrichCitationFromCrossref(baseMeta);
    state.citationFormats = formatAllCitations(enriched);
    renderCiteTab();
    if (els.citeEnrichStatus) {
      els.citeEnrichStatus.textContent = `Đã chuẩn hóa tự động từ Crossref (DOI: ${enriched.doi})`;
    }
  }
}

function showInlineCitationTooltip(pillEl) {
  if (!pillEl || !state.activeDoc || !els.citationTooltip) return;
  const nums = expandCitationNumbers(pillEl.textContent);
  if (!nums.length) return;
  const { byNum } = buildReferenceIndex(state.activeDoc);
  const matched = nums.map((n) => ({ num: n, entry: byNum.get(n) || null }));

  els.citeTooltipTitle.textContent = `Trích dẫn ${pillEl.textContent.trim()}`;
  els.citeTooltipBody.innerHTML = '';

  let foundAny = false;
  for (const item of matched) {
    const row = document.createElement('div');
    row.className = 'cite-tooltip-item';
    if (item.entry) {
      foundAny = true;
      const textDiv = document.createElement('div');
      textDiv.textContent = `[${item.num}] ${item.entry.translated || item.entry.source}`;
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.className = 'cite-tooltip-jump';
      jumpBtn.textContent = item.entry.page ? `Cuộn tới TLTK (Trang ${item.entry.page})` : 'Cuộn tới TLTK';
      jumpBtn.addEventListener('click', () => {
        els.citationTooltip.classList.add('hidden');
        scrollToBlockOrPage(item.entry.blockId, item.entry.page);
      });
      row.append(textDiv, jumpBtn);
    } else {
      row.textContent = `[${item.num}] Không tìm thấy mục tương ứng trong danh sách Tài liệu tham khảo.`;
    }
    els.citeTooltipBody.appendChild(row);
  }

  if (!foundAny && byNum.size === 0) {
    els.citeTooltipBody.innerHTML = `<div class="cite-tooltip-item">Bài báo này chưa có mục Tài liệu tham khảo được đánh số [1]..[n].</div>`;
  }

  const rect = pillEl.getBoundingClientRect();
  els.citationTooltip.classList.remove('hidden');
  const tipW = els.citationTooltip.offsetWidth || 360;
  const tipH = els.citationTooltip.offsetHeight || 160;
  const left = Math.max(12, Math.min(window.innerWidth - tipW - 12, rect.left + rect.width / 2 - tipW / 2));
  const top = rect.top > tipH + 18 ? rect.top - tipH - 10 : Math.min(window.innerHeight - tipH - 12, rect.bottom + 10);
  els.citationTooltip.style.left = `${left}px`;
  els.citationTooltip.style.top = `${top}px`;
}

function bindFourPillarEvents() {
  // 0. Live Cancel Button & Consolidated AI Tools Menu
  els.cancelTranslateBtn?.addEventListener('click', () => {
    if (els.liveTranslateBar.classList.contains('is-done')) {
      setLiveTranslateProgress(0, '', false);
    } else if (state.translateAbortController) {
      state.translateAbortController.abort();
      setLiveTranslateProgress(
        parseInt(els.liveTranslatePct?.textContent || '0', 10) || 0,
        'Đang dừng an toàn và giữ lại các phần đã dịch xong...',
        true
      );
    }
  });

  const syncAiToolsDot = () => {
    const active = Boolean(els.reflectionToggle?.checked || state.speechReader?.speaking);
    els.aiToolsActiveDot?.classList.toggle('hidden', !active);
  };

  els.aiToolsMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    els.exportDropdown?.classList.remove('open');
    els.aiToolsDropdown?.classList.toggle('open');
  });
  document.addEventListener('click', (e) => {
    if (els.aiToolsDropdown && !els.aiToolsDropdown.contains(e.target)) {
      els.aiToolsDropdown.classList.remove('open');
    }
  });
  els.reflectionToggle?.addEventListener('change', () => {
    syncAiToolsDot();
    showToast(
      els.reflectionToggle.checked
        ? 'Đã bật soát lại bản dịch bằng AI (3 bước: Dịch nháp → Soát lỗi → Hiệu đính)'
        : 'Đã tắt soát lại bản dịch bằng AI (chế độ dịch nhanh chuẩn)'
    );
  });

  // 4b. Mock defense: an AI committee reviews the paper, asks questions and marks the answers
  const defensePanel = createDefensePanel({
    modal: els.defenseModal,
    body: els.defenseBody,
    newButton: els.defenseNewBtn,
    api,
    escapeHtml,
    showToast,
    searchIndex: getActiveDocSearchIndex,
    retrievePassages: retrieveRagPassages,
    jumpToPage: (page) => scrollToBlockOrPage(null, page)
  });
  els.openDefenseBtn?.addEventListener('click', async () => {
    els.aiToolsDropdown?.classList.remove('open');
    if (!state.activeDoc) return showToast('Vui lòng mở một bài trước khi vào phản biện.');
    if (!requireAuth('phản biện và vấn đáp thử với AI')) return;
    if (!isDocumentBodyLoaded(state.activeDoc)) await ensureDocumentLoaded(state.activeDoc);
    defensePanel.open(state.activeDoc);
  });
  els.closeDefenseModalBtn?.addEventListener('click', () => defensePanel.close());
  els.defenseModal?.addEventListener('click', (e) => {
    if (e.target === els.defenseModal) defensePanel.close();
  });

  els.openSummaryBtn?.addEventListener('click', () => {
    els.aiToolsDropdown?.classList.remove('open');
    if (!state.activeDoc) {
      showToast('Vui lòng mở một bài báo để Tóm tắt nhanh AI.');
      return;
    }
    els.chatPaperDrawer?.classList.add('hidden');
    els.auditDrawer?.classList.add('hidden');
    openAiSummary();
  });

  els.openGlossaryBtn?.addEventListener('click', () => {
    els.aiToolsDropdown?.classList.remove('open');
    els.summaryDrawer?.classList.add('hidden');
    els.chatPaperDrawer?.classList.add('hidden');
    els.auditDrawer?.classList.add('hidden');
    els.glossaryDrawer?.classList.remove('hidden');
    renderGlossary();
  });

  // Glossary CSV/JSON Export & Import
  els.exportGlossaryCsvBtn?.addEventListener('click', () => {
    if (!state.glossary.length) {
      showToast('Từ điển Glossary hiện đang trống.');
      return;
    }
    const csv = exportGlossaryCsv(state.glossary);
    triggerDownload('PPP_Translate_Glossary.csv', csv, 'text/csv;charset=utf-8');
    showToast(`Đã xuất ${state.glossary.length} thuật ngữ ra file CSV`);
  });

  els.importGlossaryBtn?.addEventListener('click', () => {
    if (!requireAuth('nhập Từ điển thuật ngữ (Glossary)')) return;
    els.importGlossaryFileInput?.click();
  });

  els.importGlossaryFileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = parseGlossaryImport(raw);
      if (!parsed.length) {
        showToast('Không tìm thấy thuật ngữ hợp lệ trong file (cột: source,mode,target,domain).');
        return;
      }
      let added = 0;
      for (const item of parsed.slice(0, 200)) {
        const saved = await api.addGlossaryTerm(item);
        upsertLocalGlossary(saved);
        added++;
      }
      renderGlossary();
      renderWorkspacePanes();
      showToast(`Đã nhập thành công ${added} thuật ngữ vào Glossary!`);
    } catch (err) {
      showToast(`Lỗi nhập Glossary: ${err.message}`);
    }
  });

  // 1. 3-Mode Bilingual View Switch (2 cột / Xen kẽ / Chỉ dịch)
  els.viewModeSwitch?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-view-mode]');
    if (!btn) return;
    const mode = btn.dataset.viewMode;
    if (!mode || mode === state.viewMode) return;
    state.viewMode = mode;
    els.viewModeSwitch.querySelectorAll('.view-mode-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.viewMode === mode);
    });
    renderWorkspacePanes();
  });

  // 2. Word-level Revision Diff Toggle
  els.toggleDiffBtn?.addEventListener('click', () => {
    state.showDiff = !state.showDiff;
    renderWorkspacePanes();
  });

  // 3. Free translation on the computer: the browser's own translator, else a downloaded model (Transformers.js ONNX)
  els.offlineTranslateBtn?.addEventListener('click', () => {
    els.aiToolsDropdown?.classList.remove('open');
    runOfflineBrowserTranslation();
  });

  // 4. Read-Aloud TTS (Web Speech API)
  state.speechReader = new PaperSpeechReader({
    onBlockHighlight: (blockId) => {
      document.querySelectorAll('.speech-speaking-block').forEach((n) => n.classList.remove('speech-speaking-block'));
      if (!blockId) return;
      const el = els.targetPane.querySelector(`.paper-block[data-block-id="${blockId}"], .doc-block[data-block-id="${blockId}"]`);
      if (el) {
        el.classList.add('speech-speaking-block');
        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    },
    onStateChange: (speaking, current, total) => {
      els.speechReadBtn?.classList.toggle('is-active', speaking);
      if (els.speechReadLabel) {
        els.speechReadLabel.textContent = speaking
          ? `Dừng đọc to (${current}/${total})`
          : 'Đọc to bản dịch (Giọng nói TTS)';
      }
      syncAiToolsDot();
    }
  });

  els.speechReadBtn?.addEventListener('click', () => {
    els.aiToolsDropdown?.classList.remove('open');
    if (!state.speechReader?.isSupported()) {
      showToast('Trình duyệt hiện tại không hỗ trợ đọc giọng nói (Web Speech API).');
      return;
    }
    if (state.speechReader.speaking) {
      state.speechReader.stop();
      return;
    }
    if (!state.activeDoc) {
      showToast('Vui lòng mở một tài liệu trước khi bật Đọc to.');
      return;
    }
    const ok = state.speechReader.start(state.activeDoc, state.activeDoc.targetLang || els.targetLangSelect.value || 'vi');
    if (!ok) showToast('Không có đoạn văn bản phù hợp để đọc to.');
  });

  // 5. Chat with Paper & Sub-ms Full-Text Search (Current Paper + Cross-Paper Library Search)
  const openChatDrawer = () => {
    if (!state.activeDoc && !state.documents.length) {
      showToast('Chưa có tài liệu nào để tìm kiếm hoặc hỏi đáp.');
      return;
    }
    els.summaryDrawer?.classList.add('hidden');
    els.glossaryDrawer?.classList.add('hidden');
    els.auditDrawer?.classList.add('hidden');
    els.chatPaperDrawer?.classList.remove('hidden');
    renderChatHistory();
    setTimeout(() => els.docSearchInput?.focus(), 60);
  };
  els.openChatDrawerBtn?.addEventListener('click', openChatDrawer);
  els.closeChatDrawerBtn?.addEventListener('click', () => els.chatPaperDrawer?.classList.add('hidden'));

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      if (state.activeDoc || state.documents.length) {
        e.preventDefault();
        openChatDrawer();
      }
    } else if (e.key === 'Escape') {
      els.citationTooltip?.classList.add('hidden');
      els.citationModal?.classList.add('hidden');
      els.batchModal?.classList.add('hidden');
      if (els.defenseModal && !els.defenseModal.classList.contains('hidden')) defensePanel.close();
      els.aiToolsDropdown?.classList.remove('open');
    }
  });

  const runLiveSearch = () => {
    const q = (els.docSearchInput?.value || '').trim();
    if (!q) {
      els.docSearchResults?.classList.add('hidden');
      if (els.docSearchCount) els.docSearchCount.textContent = '';
      return;
    }
    const t0 = performance.now();
    if (!els.docSearchResults) return;
    els.docSearchResults.innerHTML = '';

    if (state.searchScope === 'library') {
      const qFold = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd');
      const libHits = [];
      for (const doc of state.documents) {
        const titleFold = String(doc.title || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd');
        const citeFold = String(doc.sourceMeta?.citationId || '').toLowerCase();
        if (titleFold.includes(qFold) || citeFold.includes(qFold)) {
          libHits.push({ doc, blockId: null, page: 1, snippet: `Tiêu đề: ${doc.title}`, score: 10 });
        }
        if (Array.isArray(doc.blocks) && doc.blocks.length) {
          const idx = buildDocSearchIndex(doc);
          const docHits = searchDocIndex(idx, q, 3);
          for (const h of docHits) {
            libHits.push({ doc, blockId: h.blockId, page: h.page, snippet: h.trg, score: h.score });
          }
        }
      }
      libHits.sort((a, b) => b.score - a.score);
      const top = libHits.slice(0, 18);
      const ms = Math.max(0.1, performance.now() - t0).toFixed(1);
      if (els.docSearchCount) els.docSearchCount.textContent = `${top.length} kết quả · ${ms}ms`;
      if (!top.length) {
        els.docSearchResults.innerHTML = `<div class="doc-search-hit" style="color:var(--text-muted);cursor:default;">Không tìm thấy "${escapeHtml(q)}" trong thư viện</div>`;
      } else {
        for (const h of top) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'doc-search-hit';
          const shortTitle = String(h.doc.title || 'Tài liệu').slice(0, 42);
          const snippet = h.snippet.length > 130 ? `${h.snippet.slice(0, 130)}…` : h.snippet;
          btn.innerHTML = `<span class="doc-search-hit-page">${escapeHtml(shortTitle)} · Tr.${h.page}</span>${escapeHtml(snippet)}`;
          btn.addEventListener('click', async () => {
            if (state.activeDoc?.id !== h.doc.id) {
              selectDocument(h.doc);
              await ensureDocumentLoaded(h.doc);
            }
            setTimeout(() => scrollToBlockOrPage(h.blockId, h.page), 120);
          });
          els.docSearchResults.appendChild(btn);
        }
      }
      els.docSearchResults.classList.remove('hidden');
      return;
    }

    const index = getActiveDocSearchIndex();
    const hits = searchDocIndex(index, q, 14);
    const ms = Math.max(0.1, performance.now() - t0).toFixed(1);
    if (els.docSearchCount) els.docSearchCount.textContent = `${hits.length} kết quả · ${ms}ms`;
    if (!hits.length) {
      els.docSearchResults.innerHTML = `<div class="doc-search-hit" style="color:var(--text-muted);cursor:default;">Không tìm thấy đoạn chứa "${escapeHtml(q)}"</div>`;
    } else {
      for (const h of hits) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'doc-search-hit';
        const snippet = h.trg.length > 150 ? `${h.trg.slice(0, 150)}…` : h.trg;
        btn.innerHTML = `<span class="doc-search-hit-page">Trang ${h.page}</span>${escapeHtml(snippet)}`;
        btn.addEventListener('click', () => scrollToBlockOrPage(h.blockId, h.page));
        els.docSearchResults.appendChild(btn);
      }
    }
    els.docSearchResults.classList.remove('hidden');
  };

  els.searchScopeTabs?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-scope]');
    if (!tab) return;
    state.searchScope = tab.dataset.scope;
    els.searchScopeTabs.querySelectorAll('.search-scope-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.scope === state.searchScope);
    });
    if (els.docSearchInput) {
      els.docSearchInput.placeholder =
        state.searchScope === 'library'
          ? 'Tìm xuyên suốt toàn bộ bài báo trong thư viện...'
          : 'Tìm nhanh trong bài (có/không dấu)...';
    }
    runLiveSearch();
  });

  els.docSearchInput?.addEventListener('input', runLiveSearch);

  els.chatQuickPrompts?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-prompt]');
    if (!chip) return;
    askPaperQuestion(chip.dataset.prompt);
  });

  els.chatPaperForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = els.chatQuestionInput?.value.trim();
    if (!q) return;
    els.chatQuestionInput.value = '';
    askPaperQuestion(q);
  });

  els.chatMessages?.addEventListener('click', (e) => {
    const jump = e.target.closest('[data-jump-page]');
    if (!jump) return;
    const pageNum = Number(jump.dataset.jumpPage);
    if (pageNum > 0) scrollToBlockOrPage(null, pageNum);
  });

  // 6. Citation Generator Modal (APA / IEEE / Chicago / Vancouver / BibTeX)
  els.openCiteModalBtn?.addEventListener('click', () => {
    els.aiToolsDropdown?.classList.remove('open');
    openCitationModal();
  });
  els.closeCitationModalBtn?.addEventListener('click', () => els.citationModal?.classList.add('hidden'));
  els.citationModal?.addEventListener('click', (e) => {
    if (e.target === els.citationModal) els.citationModal.classList.add('hidden');
  });
  els.citeFormatTabs?.addEventListener('click', (e) => {
    const tab = e.target.closest('[data-cite-fmt]');
    if (!tab || !state.citationFormats) return;
    state.activeCiteFormat = tab.dataset.citeFmt;
    els.citationOutput.textContent = state.citationFormats[state.activeCiteFormat] || '';
    els.citeFormatTabs.querySelectorAll('.cite-tab').forEach((b) => {
      b.classList.toggle('active', b.dataset.citeFmt === state.activeCiteFormat);
    });
  });
  els.copyCitationBtn?.addEventListener('click', async () => {
    const text = els.citationOutput?.textContent || '';
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      showToast(`Đã sao chép trích dẫn chuẩn ${state.activeCiteFormat.toUpperCase()}`);
    } catch {
      showToast('Không thể sao chép tự động — vui lòng bôi đen & Ctrl+C.');
    }
  });
  els.downloadBibBtn?.addEventListener('click', () => {
    const bib = state.citationFormats?.bibtex || '';
    if (!bib) return;
    const base = String(state.activeDoc?.title || 'citation').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 48);
    triggerDownload(`${base}.bib`, bib, 'application/x-bibtex;charset=utf-8');
    showToast(`Đã tải xuống ${base}.bib`);
  });

  // 7. Interactive Inline [n] Citation Tooltip (click on .cite-pill)
  const handleCiteEvent = (e) => {
    const pill = e.target.closest('.cite-pill');
    if (pill) {
      e.stopPropagation();
      showInlineCitationTooltip(pill);
    }
  };
  els.targetPane?.addEventListener('click', handleCiteEvent);
  els.sourcePane?.addEventListener('click', handleCiteEvent);
  els.closeCiteTooltipBtn?.addEventListener('click', () => els.citationTooltip?.classList.add('hidden'));
  document.addEventListener('click', (e) => {
    if (!els.citationTooltip || els.citationTooltip.classList.contains('hidden')) return;
    if (!e.target.closest('#citationTooltip') && !e.target.closest('.cite-pill')) {
      els.citationTooltip.classList.add('hidden');
    }
  });

  // 8. Batch Multi-File Translation Queue (0% -> 100% per file + overall + .ZIP download)
  const renderBatchQueue = () => {
    if (!els.batchQueueList) return;
    els.batchQueueList.innerHTML = '';
    if (!state.batchQueue.length) {
      els.batchQueueList.innerHTML = `<li style="text-align:center;color:var(--text-muted);font-size:12.5px;padding:12px;">Chưa có file nào trong hàng đợi</li>`;
      els.batchOverallWrap?.classList.add('hidden');
      els.downloadBatchZipBtn?.classList.add('hidden');
      return;
    }
    const doneCount = state.batchQueue.filter((it) => it.status === 'done').length;
    const avgPct = Math.round(state.batchQueue.reduce((s, it) => s + (it.pct || 0), 0) / state.batchQueue.length);
    els.batchOverallWrap?.classList.remove('hidden');
    if (els.batchOverallText) els.batchOverallText.textContent = `Tổng tiến độ (${doneCount}/${state.batchQueue.length} file xong)`;
    if (els.batchOverallPct) els.batchOverallPct.textContent = `${avgPct}%`;
    if (els.batchOverallFill) els.batchOverallFill.style.width = `${avgPct}%`;
    els.downloadBatchZipBtn?.classList.toggle('hidden', doneCount === 0);

    for (const item of state.batchQueue) {
      const li = document.createElement('li');
      li.className = `batch-item ${item.status === 'done' ? 'is-done' : item.status === 'error' ? 'is-error' : ''}`;
      li.innerHTML = `
        <div class="batch-item-top">
          <span class="batch-item-name">${escapeHtml(item.file.name)}</span>
          <span class="batch-item-status">${escapeHtml(item.label || `${item.pct || 0}%`)}</span>
        </div>
        <div class="live-progress-track">
          <div class="live-progress-fill" style="width:${Math.max(0, Math.min(100, Math.round(item.pct || 0)))}%"></div>
        </div>
      `;
      els.batchQueueList.appendChild(li);
    }
  };

  const enqueueBatchFiles = (fileList) => {
    const files = Array.from(fileList || []).filter((f) => /\.(pdf|docx|txt|md|tex)$/i.test(f.name));
    if (!files.length) return;
    for (const f of files) {
      state.batchQueue.push({ file: f, status: 'pending', pct: 0, label: 'Chờ dịch · 0%', doc: null });
    }
    renderBatchQueue();
  };

  els.openBatchModalBtn?.addEventListener('click', () => {
    els.aiToolsDropdown?.classList.remove('open');
    if (!requireAuth('sử dụng Dịch hàng loạt nhiều file')) return;
    renderBatchQueue();
    els.batchModal?.classList.remove('hidden');
  });
  els.closeBatchModalBtn?.addEventListener('click', () => els.batchModal?.classList.add('hidden'));
  els.batchDropzone?.addEventListener('click', () => els.batchFileInput?.click());
  els.batchDropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.batchDropzone.classList.add('dragover');
  });
  els.batchDropzone?.addEventListener('dragleave', () => els.batchDropzone.classList.remove('dragover'));
  els.batchDropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    els.batchDropzone.classList.remove('dragover');
    enqueueBatchFiles(e.dataTransfer?.files);
  });
  els.batchFileInput?.addEventListener('change', (e) => {
    enqueueBatchFiles(e.target.files);
    e.target.value = '';
  });
  els.clearBatchBtn?.addEventListener('click', () => {
    if (state.batchRunning) return;
    state.batchQueue = [];
    renderBatchQueue();
  });

  els.startBatchBtn?.addEventListener('click', async () => {
    primeFromUi();
    if (state.batchRunning || !state.batchQueue.length) return;
    if (!requireAuth('dịch hàng loạt tài liệu')) return;
    state.batchRunning = true;
    if (els.startBatchBtn) els.startBatchBtn.disabled = true;

    try {
      for (const item of state.batchQueue) {
        if (item.status === 'done') continue;
        item.status = 'running';
        item.pct = 5;
        item.label = 'Đang đọc file · 5%';
        renderBatchQueue();
        try {
          const f = item.file;
          let blocks = [];
          let title = f.name.replace(/\.[^.]+$/, '');
          let sourceType = 'text';
          let sourceMeta = { fileName: f.name, pages: 1, layout: 'single-column' };
          let pageImages = null;

          if (/\.pdf$/i.test(f.name)) {
            const pdfData = await extractPdfWithVisualLayout(f, null, await pdfExtractOptions());
            const { leanBlocks } = extractAndStripPdfAssets(pdfData.blocks);
            blocks = leanBlocks;
            pageImages = pageImagesOf(pdfData.visualPages);
            title = pdfData.title || title;
            sourceType = pdfData.sourceType;
            sourceMeta = pdfData.sourceMeta;
          } else if (/\.docx$/i.test(f.name)) {
            const ex = await extractDocxFile(f);
            const parsed = await api.uploadFile({ fileName: f.name, mimeType: f.type, plainText: ex.plainText, pages: ex.pages, layout: ex.layout });
            blocks = parsed.blocks || [];
            title = parsed.title || title;
            sourceType = 'docx';
          } else {
            const text = await f.text();
            const parsed = await api.uploadFile({ fileName: f.name, mimeType: f.type, plainText: text });
            blocks = parsed.blocks || [];
            title = parsed.title || title;
            sourceType = /\.tex$/i.test(f.name) ? 'tex' : /\.md$/i.test(f.name) ? 'md' : 'txt';
          }

          item.pct = 20;
          item.label = `Đang dịch (${blocks.length} khối) · 20%`;
          renderBatchQueue();

          const translated = await translateBlocksProgressively(
            blocks,
            {
              sourceLang: els.sourceLangSelect.value,
              targetLang: els.targetLangSelect.value,
              domain: els.domainSelect.value,
              tone: els.toneSelect.value,
              glossary: state.glossary,
              forceRetranslateFromSource: true,
              pageImages
            },
            (chunkIdx, totalChunks) => {
              item.pct = Math.min(96, Math.round(20 + (chunkIdx / Math.max(1, totalChunks)) * 75));
              item.label = `Đang dịch · ${item.pct}%`;
              renderBatchQueue();
            }
          );

          const draft = {
            id: newDocumentId(),
            title,
            folderId: state.activeFolderId || 'all',
            sourceType,
            sourceMeta,
            sourceLang: els.sourceLangSelect.value,
            targetLang: els.targetLangSelect.value,
            domain: els.domainSelect.value,
            tone: els.toneSelect.value,
            blocks: translated
          };
          let saved;
          try {
            saved = await api.saveDocument(draft);
          } catch (saveErr) {
            if (!isStorageError(saveErr)) throw saveErr;
            // the translation is done: keep it downloadable even though the cloud did not take it
            item.doc = draft;
            item.pct = 100;
            item.status = 'done';
            item.label = 'Xong · chưa lưu được vào lịch sử (hãy tải ZIP)';
            renderBatchQueue();
            showToast(saveErr.message, 10000);
            if (saveErr.code === 'STORAGE_FULL') break;
            continue;
          }
          state.documents.unshift(saved);
          item.doc = saved;
          item.pct = 100;
          item.status = 'done';
          const left = missedBlocks(translated, { sourceLang: els.sourceLangSelect.value, targetLang: els.targetLangSelect.value }).length;
          item.label = left ? `Xong · còn ${left} đoạn chưa dịch (mở file để dịch nốt)` : 'Hoàn tất · 100%';
          renderHistory();
          renderBatchQueue();
        } catch (err) {
          item.status = 'error';
          item.label = `Lỗi: ${err.message || 'Thất bại'}`;
          renderBatchQueue();
          if (err?.status === 429 && err?.code === 'DAILY_LIMIT') {
            showToast(err.message, 5000);
            break;
          }
        }
      }
      showToast('Đã xử lý xong hàng đợi dịch hàng loạt! Bạn có thể bấm Tải tất cả (.ZIP).', 4500);
    } finally {
      state.batchRunning = false;
      if (els.startBatchBtn) els.startBatchBtn.disabled = false;
    }
  });

  els.downloadBatchZipBtn?.addEventListener('click', async () => {
    const doneItems = state.batchQueue.filter((it) => it.status === 'done' && it.doc);
    if (!doneItems.length) return;
    showToast('Đang đóng gói tất cả bản dịch (.DOCX + .MD) thành 1 file .ZIP...');
    try {
      const zipEntries = [];
      for (const it of doneItems) {
        const safeBase = String(it.doc.title || it.file.name)
          .replace(/[^a-zA-Z0-9\u00C0-\u024F\u1E00-\u1EFF _-]+/g, '')
          .trim()
          .replace(/\s+/g, '_')
          .slice(0, 56) || 'document';
        try {
          const docx = await generateAcademicDocx(it.doc, {
            bilingual: false,
            fontStyleOverride: state.pdfFontOverride,
            fontNameOverride: state.customFont
          });
          const buf = docx.bytes || new Uint8Array(await docx.blob.arrayBuffer());
          zipEntries.push({ name: `${safeBase}_translated.docx`, data: buf });
        } catch {
          const md = (it.doc.blocks || []).map((b) => (typeof b.translated === 'string' ? b.translated : '')).filter(Boolean).join('\n\n');
          zipEntries.push({ name: `${safeBase}_translated.md`, data: md });
        }
      }
      const zipBlob = createZipBlob(zipEntries);
      triggerDownload(`PPP_Translate_Batch_${doneItems.length}_files.zip`, zipBlob, 'application/zip');
      showToast(`Đã tải xuống gói .ZIP gồm ${zipEntries.length} tài liệu đã dịch!`);
    } catch (err) {
      showToast(`Lỗi tạo file .ZIP: ${err.message}`);
    }
  });

  // 9. Register PWA Service Worker for instant launch & offline reading
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.protocol !== 'file:') {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
}

/** Google refuses its sign-in button inside the browsers built into chat apps: say so next to the button, with the way out. */
function addInAppBrowserNotice() {
  const app = inAppBrowserName();
  if (!app) return;
  for (const slot of [els.authGateGoogleSlot, $('googleSignInSlot')]) {
    if (!slot) continue;
    const note = document.createElement('div');
    note.className = 'inapp-note';
    note.setAttribute('role', 'note');
    note.innerHTML = `<span>Bạn đang mở trang trong <strong>${escapeHtml(app)}</strong>: Google chặn đăng nhập ở đây. Bấm <strong>⋯</strong> (hoặc nút chia sẻ) rồi chọn <strong>Mở bằng trình duyệt</strong> (Chrome, Safari).</span><button type="button" class="btn-outline">Sao chép liên kết</button>`;
    note.querySelector('button').addEventListener('click', () => {
      const copied = navigator.clipboard?.writeText(location.href) || Promise.reject(new Error('no clipboard'));
      copied.then(() => showToast('Đã sao chép liên kết, hãy dán vào Chrome hoặc Safari')).catch(() => showToast(location.href, 12000));
    });
    (slot.closest('.auth-gate-signin-box') || slot).before(note); // above the box that centres the button
  }
}

async function init() {
  populate19Languages();
  populateAcademicDomains();
  bindEvents();
  bindAuditEvents();
  bindAuthEvents();
  bindFourPillarEvents();
  setupHero3dInteractions();
  setupSyncScroll();
  setupSplitResizer();
  setupSelectionTermLookup();
  addInAppBrowserNotice();

  try {
    await reloadWorkspaceState();

    // Re-render math once KaTeX script finishes defer loading
    window.addEventListener('load', () => {
      if (window.katex) renderWorkspacePanes();
      scheduleFitMath();
    });
    // MathJax finished a formula KaTeX could not parse: redraw once with its SVG
    window.addEventListener('mathjax-rendered', () => renderWorkspacePanes());
    new MutationObserver((records) => {
      // the off-screen measuring copies made by fitMathEquations itself must not re-trigger it
      const own = (n) => n.nodeType === 1 && n.classList.contains('math-fit-probe');
      if (records.every((r) => [...r.addedNodes, ...r.removedNodes].every(own))) return;
      scheduleFitMath();
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', scheduleFitMath);
    document.fonts?.addEventListener?.('loadingdone', scheduleFitMath);
  } catch (err) {
    showToast(`Lỗi khởi tạo dữ liệu: ${err.message}`);
  }
}

init();
