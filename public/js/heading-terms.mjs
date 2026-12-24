/**
 * Standard section headings of academic papers, English <-> Vietnamese. They are translated from this table, never by a
 * model: exact, the same in every paper, and no request or token spent. Only a block that is exactly such a heading (with
 * an optional number in front and a colon/period behind) matches.
 */

const EN_VI = {
  abstract: 'Tóm tắt', summary: 'Tóm tắt', keywords: 'Từ khóa', 'key words': 'Từ khóa', 'index terms': 'Từ khóa',
  introduction: 'Giới thiệu', background: 'Bối cảnh nghiên cứu', 'literature review': 'Tổng quan tài liệu',
  'related work': 'Các nghiên cứu liên quan', 'related works': 'Các nghiên cứu liên quan',
  'theoretical framework': 'Khung lý thuyết', 'theoretical background': 'Cơ sở lý thuyết',
  method: 'Phương pháp', methods: 'Phương pháp', methodology: 'Phương pháp nghiên cứu', 'research methodology': 'Phương pháp nghiên cứu',
  'research method': 'Phương pháp nghiên cứu', 'research methods': 'Phương pháp nghiên cứu',
  'materials and methods': 'Vật liệu và phương pháp', 'experimental section': 'Phần thực nghiệm', experiments: 'Thực nghiệm',
  results: 'Kết quả', 'research results': 'Kết quả nghiên cứu', 'results and discussion': 'Kết quả và thảo luận', discussion: 'Thảo luận',
  conclusion: 'Kết luận', conclusions: 'Kết luận', 'conclusion and future work': 'Kết luận và hướng phát triển',
  'conclusions and recommendations': 'Kết luận và kiến nghị', 'conclusion and recommendations': 'Kết luận và kiến nghị',
  recommendations: 'Kiến nghị', limitations: 'Hạn chế', 'future work': 'Hướng nghiên cứu tiếp theo',
  acknowledgements: 'Lời cảm ơn', acknowledgement: 'Lời cảm ơn', acknowledgments: 'Lời cảm ơn', acknowledgment: 'Lời cảm ơn',
  references: 'Tài liệu tham khảo', bibliography: 'Tài liệu tham khảo', appendix: 'Phụ lục', appendices: 'Phụ lục',
  'supplementary material': 'Tài liệu bổ sung', 'supplementary materials': 'Tài liệu bổ sung',
  funding: 'Nguồn tài trợ', 'conflict of interest': 'Xung đột lợi ích', 'conflicts of interest': 'Xung đột lợi ích',
  'declaration of competing interest': 'Tuyên bố về lợi ích cạnh tranh', 'author contributions': 'Đóng góp của các tác giả',
  'data availability': 'Tính sẵn có của dữ liệu', 'data availability statement': 'Tính sẵn có của dữ liệu',
  'ethics statement': 'Tuyên bố đạo đức', 'ethical approval': 'Phê duyệt đạo đức', abbreviations: 'Danh mục chữ viết tắt',
  'article info': 'Thông tin bài báo', 'article information': 'Thông tin bài báo', 'article history': 'Lịch sử bài báo',
  'research article': 'Bài báo nghiên cứu', 'original article': 'Bài báo gốc', 'original research': 'Nghiên cứu gốc',
  'review article': 'Bài báo tổng quan', 'open access': 'Truy cập mở'
};

const VI_EN = {
  'tóm tắt': 'Abstract', 'từ khóa': 'Keywords', 'từ khoá': 'Keywords', 'đặt vấn đề': 'Introduction', 'giới thiệu': 'Introduction',
  'mở đầu': 'Introduction', 'tổng quan': 'Overview', 'tổng quan tài liệu': 'Literature review', 'tổng quan nghiên cứu': 'Literature review',
  'cơ sở lý thuyết': 'Theoretical background', 'cơ sở lý luận': 'Theoretical basis', 'khung lý thuyết': 'Theoretical framework',
  'phương pháp': 'Methods', 'phương pháp nghiên cứu': 'Research methods', 'đối tượng và phương pháp': 'Subjects and methods',
  'đối tượng và phương pháp nghiên cứu': 'Subjects and methods', 'vật liệu và phương pháp': 'Materials and methods',
  'vật liệu và phương pháp nghiên cứu': 'Materials and methods', 'thực nghiệm': 'Experimental',
  'kết quả': 'Results', 'kết quả nghiên cứu': 'Results', 'kết quả và bàn luận': 'Results and discussion',
  'kết quả và thảo luận': 'Results and discussion', 'kết quả nghiên cứu và bàn luận': 'Results and discussion',
  'kết quả nghiên cứu và thảo luận': 'Results and discussion', 'bàn luận': 'Discussion', 'thảo luận': 'Discussion',
  'kết luận': 'Conclusion', 'kết luận và kiến nghị': 'Conclusions and recommendations',
  'kết luận và khuyến nghị': 'Conclusions and recommendations', 'kiến nghị': 'Recommendations', 'khuyến nghị': 'Recommendations',
  'hạn chế': 'Limitations', 'lời cảm ơn': 'Acknowledgements', 'tài liệu tham khảo': 'References', 'phụ lục': 'Appendix'
};

// Vietnamese medical journals name these sections differently
const MEDICAL_DOMAIN = /^(biomed|pharmacy|public-health|neuroscience|nursing-dentistry|veterinary)$/;
const EN_VI_MEDICAL = {
  introduction: 'Đặt vấn đề', discussion: 'Bàn luận', 'results and discussion': 'Kết quả và bàn luận',
  'materials and methods': 'Đối tượng và phương pháp nghiên cứu', methods: 'Đối tượng và phương pháp nghiên cứu'
};

const VI_LETTERS = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;
const NUMBERING = /^\s*((?:\d{1,2}(?:\.\d{1,2})*\.?|[IVX]{1,5}\.|[A-H]\.|\(\d{1,2}\))(?:\s+|(?=\p{L})))?/u;

/**
 * The translation of a block that is nothing but a standard heading, else null. Keeps the number in front, the colon or
 * period behind, ** / * marks around it and all capitals.
 */
export function translateStandardHeading(source, sourceLang = 'auto', targetLang = 'vi', domain = '') {
  const raw = String(source || '').trim();
  if (!raw || raw.length > 90 || raw.includes('\n')) return null;
  const tl = String(targetLang || '').split('-')[0];
  let sl = String(sourceLang || 'auto').split('-')[0];
  const marks = /^(\*{0,3})([\s\S]*?)(\*{0,3})$/.exec(raw);
  if (!marks || marks[1] !== marks[3]) return null;
  let body = marks[2].trim();
  const number = NUMBERING.exec(body)?.[1] || '';
  body = body.slice(number.length).trim();
  const tail = /[:.]$/.exec(body)?.[0] || '';
  if (tail) body = body.slice(0, -1).trim();
  if (!body) return null;
  const key = body.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').replace(/ & /g, ' and ');
  if (sl === 'auto') sl = VI_LETTERS.test(key) || Object.prototype.hasOwnProperty.call(VI_EN, key) ? 'vi' : 'en';
  let table = null;
  if (sl === 'en' && tl === 'vi') table = MEDICAL_DOMAIN.test(domain) ? { ...EN_VI, ...EN_VI_MEDICAL } : EN_VI;
  else if (sl === 'vi' && tl === 'en') table = VI_EN;
  if (!table || !Object.prototype.hasOwnProperty.call(table, key)) return null;
  let out = table[key];
  const letters = body.replace(/[^\p{L}]/gu, '');
  if (letters.length > 1 && letters === letters.toUpperCase()) out = out.toUpperCase();
  return `${marks[1]}${number ? `${number.trim()} ` : ''}${out}${tail}${marks[3]}`;
}

// Whole table / figure cells. Out of context the engines take the everyday meaning ("Control" → "Điều khiển",
// "Sex" → "Tình dục", "Train" → "Tàu hỏa"), so these exact cells are written from the list.
const EN_VI_CELLS = new Map(Object.entries({
  age: 'Tuổi', 'age group': 'Nhóm tuổi', control: 'Đối chứng', characteristic: 'Đặc điểm', estimate: 'Ước lượng',
  frequency: 'Tần số', level: 'Mức', median: 'Trung vị', number: 'Số lượng', precision: 'Độ chuẩn xác', range: 'Khoảng',
  rank: 'Thứ hạng', recall: 'Độ phủ', scale: 'Thang đo', sex: 'Giới tính', 'standard error': 'Sai số chuẩn',
  'std. error': 'Sai số chuẩn', study: 'Nghiên cứu', train: 'Huấn luyện', training: 'Huấn luyện', type: 'Loại',
  validation: 'Kiểm định', 'p-value': 'Giá trị p', 'p value': 'Giá trị p'
}));

/** The translation of a table or figure cell that is exactly one of the listed terms, else null. */
export function translateCellTerm(source, sourceLang, targetLang, domain = '') {
  if (!(sourceLang === 'en' || sourceLang === 'auto') || targetLang !== 'vi') return null; // the listed cells are English
  const text = String(source || '').replace(/\s+/g, ' ').trim();
  if (/^(cs-ai|data-science|cv-nlp)$/.test(domain) && /^Transformers?$/.test(text)) return text; // the model, not "máy biến áp"
  const m = /^(.*?)(\s*[:*]?)$/.exec(text);
  const found = EN_VI_CELLS.get(m[1].toLowerCase());
  if (!found) return null;
  return (m[1] === m[1].toUpperCase() && m[1].length > 1 ? found.toUpperCase() : found) + m[2];
}
