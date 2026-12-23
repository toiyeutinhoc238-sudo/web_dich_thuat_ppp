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

## Tests

```
npm install
npm test            # 73 fast tests: exports (19 languages), in-place PDF, .docx, hard-shield, HTTP layer
npm run test:layout # layout extraction on the sample papers (needs the PDFs, puppeteer-core and Chrome; CHROME_PATH)
```

The layout tests are skipped automatically when the sample PDFs (git-ignored), `puppeteer-core` or Chrome are missing.
`scripts/audit-layout.js` and `scripts/audit-inplace.js` run the same checks on any single PDF.
