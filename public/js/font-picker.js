/**
 * Font picker: the whole Microsoft Word font set (+ common macOS / CJK faces) and, in Chrome/Edge, every font
 * installed on this computer (Local Font Access API). The chosen family is used for the on-screen paper,
 * printing AND the exported Word file (Word keeps the family name, so it renders with that font when installed).
 */

/** [family, category]  category: serif | sans | mono | cjk | display */
export const WORD_FONTS = [
  // Serif
  ['Times New Roman', 'serif'], ['Cambria', 'serif'], ['Georgia', 'serif'], ['Garamond', 'serif'], ['Book Antiqua', 'serif'],
  ['Palatino Linotype', 'serif'], ['Bookman Old Style', 'serif'], ['Century', 'serif'], ['Century Schoolbook', 'serif'],
  ['Constantia', 'serif'], ['Perpetua', 'serif'], ['Baskerville Old Face', 'serif'], ['Bell MT', 'serif'], ['Calisto MT', 'serif'],
  ['Goudy Old Style', 'serif'], ['Footlight MT Light', 'serif'], ['Rockwell', 'serif'], ['Sitka Text', 'serif'], ['Sitka Small', 'serif'],
  ['Cambria Math', 'serif'], ['Palatino', 'serif'], ['Times', 'serif'], ['Charter', 'serif'], ['Source Serif 4', 'serif'],
  ['MS Serif', 'serif'], ['Bodoni MT', 'serif'], ['Californian FB', 'serif'], ['Lucida Bright', 'serif'], ['Minion Pro', 'serif'],
  // Sans-serif
  ['Arial', 'sans'], ['Calibri', 'sans'], ['Calibri Light', 'sans'], ['Segoe UI', 'sans'], ['Segoe UI Light', 'sans'], ['Segoe UI Semibold', 'sans'],
  ['Tahoma', 'sans'], ['Verdana', 'sans'], ['Trebuchet MS', 'sans'], ['Candara', 'sans'], ['Corbel', 'sans'], ['Century Gothic', 'sans'],
  ['Franklin Gothic Book', 'sans'], ['Franklin Gothic Medium', 'sans'], ['Gill Sans MT', 'sans'], ['Lucida Sans Unicode', 'sans'],
  ['Lucida Sans', 'sans'], ['Microsoft Sans Serif', 'sans'], ['Arial Narrow', 'sans'], ['Arial Black', 'sans'], ['Bahnschrift', 'sans'],
  ['Aptos', 'sans'], ['Aptos Display', 'sans'], ['Tw Cen MT', 'sans'], ['Helvetica', 'sans'], ['Helvetica Neue', 'sans'], ['Optima', 'sans'],
  ['Avenir', 'sans'], ['Inter', 'sans'], ['Open Sans', 'sans'], ['Roboto', 'sans'], ['Noto Sans', 'sans'], ['Myriad Pro', 'sans'],
  ['Comic Sans MS', 'sans'], ['MS Gothic', 'sans'], ['Univers', 'sans'], ['Leelawadee UI', 'sans'], ['Nirmala UI', 'sans'], ['Ebrima', 'sans'],
  // Monospace
  ['Courier New', 'mono'], ['Consolas', 'mono'], ['Lucida Console', 'mono'], ['Cascadia Code', 'mono'], ['Cascadia Mono', 'mono'], ['Menlo', 'mono'],
  ['Monaco', 'mono'], ['Source Code Pro', 'mono'],
  // East Asian
  ['SimSun', 'cjk'], ['NSimSun', 'cjk'], ['SimHei', 'cjk'], ['KaiTi', 'cjk'], ['FangSong', 'cjk'], ['Microsoft YaHei', 'cjk'], ['Microsoft JhengHei', 'cjk'],
  ['PMingLiU', 'cjk'], ['MingLiU', 'cjk'], ['DengXian', 'cjk'], ['MS Mincho', 'cjk'], ['MS PMincho', 'cjk'], ['MS PGothic', 'cjk'], ['Yu Mincho', 'cjk'],
  ['Yu Gothic', 'cjk'], ['Meiryo', 'cjk'], ['Malgun Gothic', 'cjk'], ['Batang', 'cjk'], ['Gulim', 'cjk'], ['Dotum', 'cjk'], ['Gungsuh', 'cjk'],
  ['Noto Sans CJK SC', 'cjk'], ['Noto Serif CJK SC', 'cjk'], ['PingFang SC', 'cjk'], ['Hiragino Sans', 'cjk'], ['Apple SD Gothic Neo', 'cjk'],
  // Display
  ['Impact', 'display'], ['Segoe Print', 'display'], ['Segoe Script', 'display'], ['Brush Script MT', 'display'], ['Cooper Black', 'display'],
  ['Copperplate Gothic Light', 'display'], ['Elephant', 'display'], ['Gabriola', 'display'], ['Georgia Pro', 'display'], ['Papyrus', 'display']
];

const GENERIC = { serif: 'serif', sans: 'sans-serif', mono: 'monospace', cjk: 'sans-serif', display: 'sans-serif' };

/** CSS font-family stack for a chosen family (with sensible fallbacks so Vietnamese text never falls to a tofu box). */
export function fontStackFor(family, category) {
  const cat = category || WORD_FONTS.find(([f]) => f === family)?.[1] || 'sans';
  const mid = cat === 'serif' ? '"Times New Roman", Georgia, ' : cat === 'mono' ? '' : 'Arial, ';
  return `"${family}", ${mid}${GENERIC[cat] || 'sans-serif'}`;
}

let probeCtx = null;
const installedCache = new Map();
/** Canvas width probe: a font is "installed" when it renders differently from every generic fallback. */
export function isFontInstalled(family) {
  if (installedCache.has(family)) return installedCache.get(family);
  if (!probeCtx) probeCtx = document.createElement('canvas').getContext('2d');
  const text = 'mmmmmmmmmmlliWÀỆƯ 0123';
  const width = (stack) => {
    probeCtx.font = `72px ${stack}`;
    return probeCtx.measureText(text).width;
  };
  const bases = ['monospace', 'serif', 'sans-serif'];
  const baseW = bases.map((b) => width(b));
  const ok = bases.some((b, i) => width(`"${family}", ${b}`) !== baseW[i]);
  installedCache.set(family, ok);
  return ok;
}

const CAT_LABEL = {
  local: 'Phông cài trên máy bạn',
  serif: 'Có chân (Serif)',
  sans: 'Không chân (Sans-serif)',
  mono: 'Monospace',
  cjk: 'Chữ Á Đông (Trung · Nhật · Hàn)',
  display: 'Trang trí'
};

/**
 * Builds the popover. Options: { anchor, getState: () => ({ custom, mode }), onSelect: ({ family|null, category, mode }) => void }
 * mode: 'auto' (match source PDF) | 'serif' | 'sans' | 'custom'
 */
export function createFontPicker({ anchor, getState, onSelect }) {
  const pop = document.createElement('div');
  pop.className = 'font-picker hidden';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Chọn phông chữ');
  pop.innerHTML = `
    <div class="fp-head">
      <input type="search" class="fp-search" placeholder="Tìm phông chữ…" aria-label="Tìm phông chữ" />
    </div>
    <div class="fp-list" role="listbox"></div>
    <div class="fp-foot">
      <button type="button" class="fp-local">Tải toàn bộ phông trên máy tính này</button>
      <span class="fp-hint">Phông được chọn dùng cho bản xem, bản in và file Word. Phông mờ là chưa cài trên máy này (Word vẫn dùng nếu máy mở file có phông đó).</span>
    </div>`;
  document.body.appendChild(pop);

  const list = pop.querySelector('.fp-list');
  const search = pop.querySelector('.fp-search');
  const localBtn = pop.querySelector('.fp-local');
  let localFamilies = [];

  const item = (label, sub, style, active, data, muted = false) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `fp-item${active ? ' active' : ''}${muted ? ' muted' : ''}`;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', active ? 'true' : 'false');
    b.dataset.mode = data.mode;
    if (data.family) b.dataset.family = data.family;
    if (data.category) b.dataset.category = data.category;
    b.innerHTML = `<span class="fp-name"></span><span class="fp-sample">Aa Tiếng Việt</span>`;
    b.querySelector('.fp-name').textContent = label + (sub ? ` · ${sub}` : '');
    if (style) b.querySelector('.fp-sample').style.fontFamily = style;
    if (muted) b.title = 'Chưa cài trên máy này — bản xem tạm hiển thị phông thay thế, file Word vẫn ghi tên phông này';
    return b;
  };

  function render() {
    const { custom, mode } = getState();
    const q = search.value.trim().toLowerCase();
    list.innerHTML = '';
    const heading = (t) => {
      const h = document.createElement('div');
      h.className = 'fp-group';
      h.textContent = t;
      list.appendChild(h);
    };
    if (!q) {
      heading('Mặc định');
      list.appendChild(item('Theo bản gốc (tự động)', 'giữ phông của tài liệu', null, mode === 'auto' && !custom, { mode: 'auto' }));
      list.appendChild(item('Serif học thuật', 'Times New Roman', '"Times New Roman", serif', mode === 'serif' && !custom, { mode: 'serif' }));
      list.appendChild(item('Sans-serif hiện đại', 'Arial', 'Arial, sans-serif', mode === 'sans' && !custom, { mode: 'sans' }));
    }
    const seen = new Set();
    const addGroup = (key, fonts) => {
      const rows = fonts.filter(([f]) => (!q || f.toLowerCase().includes(q)) && !seen.has(f.toLowerCase()));
      if (!rows.length) return;
      heading(`${CAT_LABEL[key]} (${rows.length})`);
      for (const [family, cat] of rows) {
        seen.add(family.toLowerCase());
        const installed = isFontInstalled(family);
        list.appendChild(item(family, '', fontStackFor(family, cat), custom === family, { mode: 'custom', family, category: cat }, !installed));
      }
    };
    addGroup('local', localFamilies.map((f) => [f, 'sans']));
    for (const key of ['serif', 'sans', 'mono', 'cjk', 'display']) addGroup(key, WORD_FONTS.filter(([, c]) => c === key));
    if (!list.querySelector('.fp-item')) {
      const e = document.createElement('div');
      e.className = 'fp-empty';
      e.textContent = 'Không có phông nào khớp.';
      list.appendChild(e);
    }
  }

  list.addEventListener('click', (e) => {
    const b = e.target.closest('.fp-item');
    if (!b) return;
    const mode = b.dataset.mode;
    onSelect({ mode, family: mode === 'custom' ? b.dataset.family : null, category: b.dataset.category || null });
    render();
    close();
  });
  search.addEventListener('input', render);

  if (typeof window.queryLocalFonts !== 'function') {
    localBtn.style.display = 'none';
  }
  localBtn.addEventListener('click', async () => {
    try {
      localBtn.disabled = true;
      localBtn.textContent = 'Đang đọc danh sách phông…';
      const faces = await window.queryLocalFonts();
      localFamilies = [...new Set(faces.map((f) => f.family))].sort((a, b) => a.localeCompare(b));
      for (const f of localFamilies) installedCache.set(f, true);
      localBtn.textContent = `Đã nạp ${localFamilies.length} phông trên máy`;
      render();
    } catch {
      localBtn.textContent = 'Trình duyệt không cấp quyền đọc phông — thử lại';
      localBtn.disabled = false;
    }
  });

  function place() {
    const r = anchor.getBoundingClientRect();
    const w = Math.min(380, window.innerWidth - 16);
    pop.style.width = `${w}px`;
    pop.style.top = `${Math.round(r.bottom + 8)}px`;
    pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
    pop.style.maxHeight = `${Math.max(240, window.innerHeight - r.bottom - 24)}px`;
  }
  function open() {
    render();
    place();
    pop.classList.remove('hidden');
    anchor.setAttribute('aria-expanded', 'true');
    search.focus({ preventScroll: true });
    list.querySelector('.fp-item.active')?.scrollIntoView({ block: 'center' });
  }
  function close() {
    pop.classList.add('hidden');
    anchor.setAttribute('aria-expanded', 'false');
  }
  document.addEventListener('mousedown', (e) => {
    if (pop.classList.contains('hidden')) return;
    if (!pop.contains(e.target) && !anchor.contains(e.target)) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !pop.classList.contains('hidden')) close();
  });
  window.addEventListener('resize', () => !pop.classList.contains('hidden') && place());

  return { open, close, toggle: () => (pop.classList.contains('hidden') ? open() : close()) };
}
