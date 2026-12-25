# PPP Translate — Ứng dụng Web Dịch Thuật Tài Liệu Học Thuật Đa Ngôn Ngữ

Ứng dụng Full-stack (Node.js + Modular Web UI) thiết kế theo phong cách tối giản học thuật (**DeepL × Notion × Overleaf**), tối ưu cho việc đọc, đối chiếu song ngữ và biên dịch bài báo khoa học (paper PDF 2 cột, abstract, luận văn, báo cáo nghiên cứu).

## Kiến trúc hệ thống

```text
web phien dich paper/
├── server.js                  # Node.js HTTP Server & REST API
├── lib/
│   ├── store.js               # Lưu trữ JSON (thư mục, lịch sử dịch, Glossary) + dữ liệu mẫu
│   ├── parser.js              # Phân tích văn bản học thuật, PDF/DOCX/MD/TXT, arXiv/DOI, bảng & LaTeX
│   ├── translator.js          # Bộ máy dịch học thuật (hỗ trợ Gemini API + fallback nội bộ theo Glossary & Văn phong)
│   └── exporter.js            # Xuất file Markdown, Word (.DOC/.DOCX), Song ngữ 2 cột
├── public/
│   ├── index.html             # Bố cục 3 vùng responsive (Sidebar, Toolbar, Split Workspace, Drawers)
│   ├── css/styles.css         # Design System Light/Dark Mode (Academic Blue / Indigo)
│   └── js/
│       ├── math-renderer.js   # Render công thức LaTeX (KaTeX + fallback offline không vỡ ký hiệu)
│       ├── api.js             # Frontend REST Client
│       └── app.js             # Sync Scroll, Split Resizer, Inline Edit, Term Popover, Heavy PDF Loader
└── data/
    └── store.json             # Tự động tạo khi chạy server
```

## Bản chạy Public (GitHub Pages)

- **Live URL:** https://toiyeutinhoc238-sudo.github.io/web_dich_thuat_ppp/
- Tự động triển khai qua GitHub Actions ([deploy-pages.yml](.github/workflows/deploy-pages.yml)) mỗi khi đẩy code lên nhánh `main`, hỗ trợ lưu lịch sử & Glossary trực tiếp trên trình duyệt (`localStorage`).

## Khởi chạy cục bộ (Full-stack Node.js)

```bash
npm start
```

Mở trình duyệt tại: `http://localhost:3000`

### Kết nối mô hình AI trực tiếp (Tùy chọn)
Ứng dụng chạy mượt ngay lập tức với bộ máy dịch học thuật tích hợp sẵn. Nếu muốn kết nối trực tiếp Gemini API cho bản dịch thời gian thực:

```powershell
$env:GEMINI_API_KEY="YOUR_API_KEY"
npm start
```

## Giới hạn khi public (mỗi tài khoản)

Mặc định nằm trong `lib/limits.js`; đổi bằng biến môi trường (đặt trên Render, mục Environment).

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `DAILY_TRANSLATION_LIMIT` | 5 | Lượt dịch mỗi ngày |
| `DAILY_TRANSLATE_CHARS` | 2000000 | Ký tự gửi dịch mỗi ngày (khoảng 500 trang) |
| `DAILY_TRANSLATE_REQUESTS` | 1000 | Yêu cầu dịch mỗi ngày |
| `DAILY_ASSIST_LIMIT` | 60 | Tóm tắt + hỏi đáp mỗi ngày |
| `DAILY_EXPLAIN_LIMIT` | 150 | Giải thích thuật ngữ bằng AI mỗi ngày |
| `OCR_DAILY_LIMIT_PER_USER` | 60 | OCR ảnh/trang mỗi ngày |
| `MAX_USER_DOCUMENTS_MB` | 40 | Tổng dung lượng bản dịch đã lưu (vượt thì không lưu thêm) |
| `MAX_USER_PDF_MB` / `MAX_CLOUD_PDFS_PER_USER` | 30 / 8 | PDF gốc lưu trên cloud (vượt thì xoá file cũ nhất) |
| `PDF_STORAGE_BUDGET_MB` | 200 | PDF gốc của mọi người cộng lại |
| `DB_SOFT_LIMIT_MB` / `DB_HARD_LIMIT_MB` | 420 / 480 | Database gần đầy: dọn bộ đệm tra cứu và bộ nhớ dịch trước; quá mức trên thì không lưu mới |
| `TRANSLATION_CACHE_MAX_ENTRIES` | 40000 | Bộ nhớ dịch chung trên MongoDB (đoạn đã được AI dịch, giữ 60 ngày, khoảng 40 MB khi đầy) |

## Tests

```
npm install
npm test            # about 300 tests: exports (19 languages), in-place PDF, .docx, hard-shield, HTTP layer, PPP Check, citation repair, page-mirror helpers
npm run test:layout # layout extraction on the sample papers (needs the PDFs, puppeteer-core and Chrome; CHROME_PATH)
```

GitHub Actions (`.github/workflows/test.yml`) runs `npm test` on every push to `main` and on pull requests, with the browser tests and
a throw-away MongoDB. With Render's Auto-Deploy set to "After CI Checks Pass", a push that fails is not deployed.

The layout tests are skipped automatically when the sample PDFs (git-ignored), `puppeteer-core` or Chrome are missing.
`test/layout-synthetic.test.js` needs no sample PDF: it builds a small paper with pdf-lib (a second title, a numbered heading at the top of a page,
a reference line with "vol. 215" in the bottom margin, body lines under the header zone) and checks that none of that text is dropped while the
running header still is.
`scripts/audit-layout.js` and `scripts/audit-inplace.js` run the same checks on any single PDF; `scripts/audit-corpus.js` runs them on a whole folder.

Other checks (all need Node only unless stated):

```
node scripts/fuzz.js                                  # 1,000,000 random cases over the pure text functions (about 10 s)
node scripts/fuzz-pdf.js                              # random PDFs through the in-place export
node scripts/fuzz-deep.js                             # 1,000,000 more cases over the translation checks, citation repair, job limiter, session tokens,
                                                      # SSRF guard, glossary CSV, diff, language detection and page-mirror helpers (about 2 min)
node scripts/eval-ppp-check.js --pairs=a.json,b.json  # fault injection into real translations: how many damaged blocks PPP Check reports, how many clean ones it flags
node --expose-gc --max-old-space-size=400 scripts/soak-server.js   # 1,000,000 normal + hostile requests against the real server: no 5xx, no leak, no source file served
node scripts/build-world-corpus.js <dir>              # country- and language-stratified open-access sample (OpenAlex), 86 countries / 39 languages, kept outside the repo
node scripts/audit-corpus.js <pdfDir> <outDir> [--compare=<oldOutDir>] [--root=<other copy of public/>]
                                                      # layout audit of a whole folder with one Chrome: lost text, suspect dropped text, overlap, reading order, timeouts
node scripts/audit-layout.js file.pdf out.json        # text lost / outside every block (needs puppeteer-core + Chrome)
node scripts/audit-preview.js file.pdf [--shots dir]  # real app: scale, fill and cut-off text of every translated page sheet (puppeteer-core + Chrome)
node scripts/e2e-server.js --repair a.pdf --export file.pdf doc.json --heap 380 --concurrent 3
                                                      # /api/repair-pdf and /api/export-pdf-inplace under a heap cap, peak RSS must stay < 512 MB
```

`npm start` runs Node with `--max-old-space-size=400` and the memory-hungry PDF jobs (repair, in-place export) run one at a time
(four may wait, the next gets 503 `SERVER_BUSY` with `Retry-After`), which keeps a 512 MB instance alive.

In the browser a PDF is read by one pdf.js worker. On a computer that reports 8 GB of memory and 8 threads or more, a paper whose pages
are slow to draw (large scans) has its coming pages drawn ahead in up to three more (`public/js/page-pool.mjs`); the output is the same.

## Giấy phép & ghi công

Dự án phát hành theo **GNU AGPL-3.0-or-later** (xem `LICENSE`). `lib/pdf2zh-core.js` và `public/js/pdf-hard-shield.js` là bản port sang JavaScript từ [PDFMathTranslate](https://github.com/Byaidu/PDFMathTranslate) (c) Byaidu và cộng sự, AGPL-3.0: quy tắc `vflag` (font/ký tự công thức), mã `{vN}`, danh sách lớp bố cục bỏ qua, bảng line-height theo ngôn ngữ, khoá cache. Phần phụ thuộc pdfminer/ONNX (đọc từng glyph, mô hình DocLayout) không port nguyên văn được nên được điều chỉnh. Theo AGPL §13, mã nguồn bản đang chạy có tại liên kết "Source code" trong giao diện.

OCR cục bộ dùng [tesseract.js](https://github.com/naptha/tesseract.js) (Apache-2.0), tải từ CDN khi cần; ảnh không rời trình duyệt.
