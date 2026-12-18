const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

const SEED_DATA = {
  folders: [
    { id: 'all', name: 'Tất cả tài liệu', icon: 'layers', system: true },
    { id: 'cs-ai', name: 'AI & Khoa học máy tính', icon: 'cpu', system: false },
    { id: 'biomed', name: 'Y sinh & Lâm sàng', icon: 'activity', system: false },
    { id: 'education', name: 'Khoa học giáo dục', icon: 'book', system: false },
    { id: 'economics', name: 'Kinh tế & Chính sách', icon: 'bar-chart', system: false },
    { id: 'thesis', name: 'Luận văn & Bản thảo', icon: 'file-text', system: false }
  ],
  glossary: [
    {
      id: 'g-1',
      source: 'Attention Mechanism',
      mode: 'keep',
      target: 'Attention Mechanism',
      domain: 'cs-ai',
      note: 'Giữ nguyên thuật ngữ gốc chuẩn trong cộng đồng Deep Learning.'
    },
    {
      id: 'g-2',
      source: 'Transformer',
      mode: 'keep',
      target: 'Transformer',
      domain: 'cs-ai',
      note: 'Tên kiến trúc mô hình chuẩn, không dịch sang "máy biến áp".'
    },
    {
      id: 'g-3',
      source: 'Ablation Study',
      mode: 'fixed',
      target: 'Nghiên cứu loại bỏ thành phần (Ablation Study)',
      domain: 'cs-ai',
      note: 'Dịch kèm thuật ngữ gốc trong ngoặc ở lần đầu.'
    },
    {
      id: 'g-4',
      source: 'p-value',
      mode: 'keep',
      target: 'p-value',
      domain: 'biomed',
      note: 'Ký hiệu thống kê chuẩn quốc tế.'
    },
    {
      id: 'g-5',
      source: 'Randomized Controlled Trial',
      mode: 'fixed',
      target: 'Thử nghiệm lâm sàng ngẫu nhiên có đối chứng (RCT)',
      domain: 'biomed',
      note: 'Chuẩn thuật ngữ y khoa tiếng Việt.'
    },
    {
      id: 'g-6',
      source: 'Formative Assessment',
      mode: 'fixed',
      target: 'Đánh giá quá trình',
      domain: 'education',
      note: 'Thuật ngữ chuẩn trong Khoa học giáo dục.'
    },
    {
      id: 'g-7',
      source: 'Self-Attention',
      mode: 'fixed',
      target: 'cơ chế Tự chú ý (Self-Attention)',
      domain: 'cs-ai',
      note: 'Thống nhất xuyên suốt bài báo.'
    }
  ],
  documents: [
    {
      id: 'doc-attention',
      title: 'Attention Is All You Need (arXiv:1706.03762)',
      folderId: 'cs-ai',
      sourceType: 'pdf-2col',
      sourceMeta: {
        fileName: 'Vaswani_2017_Attention_Is_All_You_Need.pdf',
        pages: 15,
        layout: '2-column',
        citationId: 'arXiv:1706.03762'
      },
      sourceLang: 'en',
      targetLang: 'vi',
      domain: 'cs-ai',
      tone: 'formal',
      updatedAt: '2026-12-18T11:30:00Z',
      summary: {
        objective: 'Đề xuất kiến trúc mạng nơ-ron mới mang tên Transformer dựa hoàn toàn vào cơ chế chú ý (Attention Mechanism), loại bỏ hoàn toàn cấu trúc hồi quy (RNN) và tích chập (CNN) trong bài toán chuyển đổi chuỗi (sequence transduction).',
        methodology: 'Sử dụng kiến trúc Encoder-Decoder gồm 6 tầng xếp chồng, tích hợp Scaled Dot-Product Attention và Multi-Head Attention song song hóa hoàn toàn, kết hợp mã hóa vị trí (Positional Encoding) dạng hàm sin/cos.',
        findings: 'Đạt điểm BLEU 28.4 trên tác vụ dịch Anh–Đức (WMT 2014), vượt trội hơn các mô hình tốt nhất trước đó hơn 2 điểm BLEU, đồng thời giảm thời gian huấn luyện xuống chỉ còn 3.5 ngày trên 8 GPU P100.',
        limitations: 'Độ phức tạp tính toán và bộ nhớ của Self-Attention tăng bậc hai O(n²) theo độ dài chuỗi đầu vào, gây thách thức khi xử lý các tài liệu siêu dài như văn bản toàn văn, âm thanh hoặc hình ảnh độ phân giải cao.',
        keywords: ['Transformer', 'Scaled Dot-Product Attention', 'Multi-Head Attention', 'Neural Machine Translation', 'WMT 2014']
      },
      blocks: [
        {
          id: 'b1',
          type: 'title',
          source: 'Attention Is All You Need',
          translated: 'Cơ chế Chú ý là tất cả những gì bạn cần (Attention Is All You Need)',
          edited: false
        },
        {
          id: 'b2',
          type: 'meta',
          source: 'Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit, Llion Jones, Aidan N. Gomez, Łukasz Kaiser, Illia Polosukhin — Google Brain & Google Research [1]',
          translated: 'Ashish Vaswani, Noam Shazeer, Niki Parmar, Jakob Uszkoreit, Llion Jones, Aidan N. Gomez, Łukasz Kaiser, Illia Polosukhin — Google Brain & Google Research [1]',
          edited: false
        },
        {
          id: 'b3',
          type: 'heading',
          level: 2,
          source: 'Abstract',
          translated: 'Tóm tắt (Abstract)',
          edited: false
        },
        {
          id: 'b4',
          type: 'paragraph',
          source: 'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. The best performing models also connect the encoder and decoder through an Attention Mechanism [2, 3]. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely.',
          translated: 'Các mô hình chuyển đổi chuỗi (sequence transduction) chiếm ưu thế hiện nay dựa trên các mạng nơ-ron hồi quy hoặc tích chập phức tạp bao gồm một bộ mã hóa và một bộ giải mã. Những mô hình có hiệu năng cao nhất cũng kết nối bộ mã hóa và bộ giải mã thông qua một Attention Mechanism [2, 3]. Chúng tôi đề xuất một kiến trúc mạng đơn giản mới mang tên Transformer, dựa hoàn toàn vào các cơ chế chú ý, loại bỏ hoàn toàn cấu trúc hồi quy và tích chập.',
          edited: false
        },
        {
          id: 'b5',
          type: 'heading',
          level: 2,
          source: '3.2.1 Scaled Dot-Product Attention',
          translated: '3.2.1 Cơ chế Chú ý tích vô hướng có chuẩn hóa (Scaled Dot-Product Attention)',
          edited: false
        },
        {
          id: 'b6',
          type: 'paragraph',
          source: 'We compute the matrix of outputs as a weighted sum of the values, where the weight assigned to each value is computed by a compatibility function of the query with the corresponding key. In practice, we compute the Self-Attention function on a set of queries simultaneously, packed together into a matrix $Q$. The keys and values are also packed together into matrices $K$ and $V$ [4].',
          translated: 'Chúng tôi tính toán ma trận đầu ra dưới dạng tổng có trọng số của các giá trị (values), trong đó trọng số gán cho mỗi giá trị được xác định bằng một hàm tương thích giữa truy vấn (query) và khóa (key) tương ứng. Trong thực tế, chúng tôi tính toán hàm cơ chế Tự chú ý (Self-Attention) đồng thời trên một tập hợp các truy vấn được gộp vào ma trận $Q$. Các khóa và giá trị cũng được đóng gói tương ứng vào các ma trận $K$ và $V$ [4].',
          edited: false
        },
        {
          id: 'b7',
          type: 'math',
          source: '$$\\mathrm{Attention}(Q, K, V) = \\mathrm{softmax}\\left(\\frac{Q K^T}{\\sqrt{d_k}}\\right) V$$',
          translated: '$$\\mathrm{Attention}(Q, K, V) = \\mathrm{softmax}\\left(\\frac{Q K^T}{\\sqrt{d_k}}\\right) V$$',
          edited: false
        },
        {
          id: 'b8',
          type: 'paragraph',
          source: 'While for small values of $d_k$ the two mechanisms perform similarly, additive attention outperforms dot product attention without scaling for larger values of $d_k$. We suspect that for large values of $d_k$, the dot products grow large in magnitude, pushing the softmax function into regions where it has extremely small gradients. To counteract this effect, we scale the dot products by $\\frac{1}{\\sqrt{d_k}}$.',
          translated: 'Trong khi với các giá trị nhỏ của $d_k$, hai cơ chế cho hiệu năng tương đương, thì cơ chế chú ý cộng (additive attention) lại vượt trội hơn tích vô hướng không chuẩn hóa khi $d_k$ lớn. Chúng tôi nhận định rằng với các giá trị lớn của $d_k$, tích vô hướng tăng rất mạnh về độ lớn, đẩy hàm softmax vào các vùng có gradient cực nhỏ. Để khắc phục hiện tượng này, chúng tôi chuẩn hóa tích vô hướng bằng hệ số $\\frac{1}{\\sqrt{d_k}}$.',
          edited: false
        },
        {
          id: 'b9',
          type: 'heading',
          level: 2,
          source: 'Table 1: Experimental Results on WMT 2014 Translation Tasks',
          translated: 'Bảng 1: Kết quả thực nghiệm trên tác vụ dịch máy WMT 2014',
          edited: false
        },
        {
          id: 'b10',
          type: 'table',
          source: {
            headers: ['Model', 'EN-DE BLEU', 'EN-FR BLEU', 'Training Cost (FLOPs)'],
            rows: [
              ['ByteNet [18]', '23.75', '—', '—'],
              ['GNMT + RL [38]', '24.60', '39.92', '2.3 × 10¹⁹'],
              ['ConvS2S [9]', '25.16', '40.46', '9.6 × 10¹⁸'],
              ['Transformer (base)', '27.30', '38.10', '3.3 × 10¹⁸'],
              ['Transformer (big)', '28.40', '41.80', '2.3 × 10¹⁹']
            ]
          },
          translated: {
            headers: ['Mô hình', 'BLEU Anh–Đức', 'BLEU Anh–Pháp', 'Chi phí huấn luyện (FLOPs)'],
            rows: [
              ['ByteNet [18]', '23.75', '—', '—'],
              ['GNMT + RL [38]', '24.60', '39.92', '2.3 × 10¹⁹'],
              ['ConvS2S [9]', '25.16', '40.46', '9.6 × 10¹⁸'],
              ['Transformer (cơ bản)', '27.30', '38.10', '3.3 × 10¹⁸'],
              ['Transformer (lớn)', '28.40', '41.80', '2.3 × 10¹⁹']
            ]
          },
          edited: false
        },
        {
          id: 'b11',
          type: 'footnote',
          source: '[1] Equal contribution. Listing order is random. [2] Bahdanau et al., Neural Machine Translation by Jointly Learning to Align and Translate, ICLR 2015. [4] Ablation Study details are reported in Section 6.2.',
          translated: '[1] Đóng góp ngang nhau; thứ tự tác giả được sắp xếp ngẫu nhiên. [2] Bahdanau et al., Dịch máy nơ-ron bằng cách học đồng thời căn chỉnh và dịch, ICLR 2015. [4] Chi tiết Nghiên cứu loại bỏ thành phần (Ablation Study) được trình bày tại Mục 6.2.',
          edited: false
        }
      ]
    },
    {
      id: 'doc-biomed',
      title: 'Efficacy of AI-Assisted Early Sepsis Screening in ICU (NEJM / DOI)',
      folderId: 'biomed',
      sourceType: 'doi',
      sourceMeta: {
        fileName: 'DOI: 10.1056/NEJMoa2401829',
        pages: 11,
        layout: '2-column',
        citationId: '10.1056/NEJMoa2401829'
      },
      sourceLang: 'en',
      targetLang: 'vi',
      domain: 'biomed',
      tone: 'formal',
      updatedAt: '2026-12-17T16:45:00Z',
      summary: {
        objective: 'Đánh giá hiệu quả lâm sàng của hệ thống cảnh báo sớm nhiễm khuẩn huyết ứng dụng học sâu tại các khoa Hồi sức tích cực (ICU) đa trung tâm.',
        methodology: 'Thiết kế Thử nghiệm lâm sàng ngẫu nhiên có đối chứng (RCT) theo cụm trên 12 bệnh viện với 4,820 bệnh nhân trưởng thành, so sánh thời gian khởi trị kháng sinh và tỷ lệ tử vong sau 28 ngày.',
        findings: 'Nhóm can thiệp giảm 18.4% nguy cơ tử vong tương đối tại ngày thứ 28 ($p$-value = 0.004) và rút ngắn thời gian trung vị từ lúc khởi phát đến khi truyền kháng sinh xuống còn 42 phút.',
        limitations: 'Tỷ lệ cảnh báo dương tính giả vẫn ở mức 14.2%, có thể gây hiện tượng mệt mỏi cảnh báo (alert fatigue) ở điều dưỡng trong giai đoạn quá tải.',
        keywords: ['Sepsis', 'ICU', 'Randomized Controlled Trial', 'p-value', 'Early Warning System']
      },
      blocks: [
        {
          id: 'm1',
          type: 'title',
          source: 'Multicenter Evaluation of Deep Learning Early Sepsis Alerts in Critical Care',
          translated: 'Đánh giá đa trung tâm hệ thống cảnh báo sớm nhiễm khuẩn huyết bằng Học sâu trong Hồi sức tích cực',
          edited: false
        },
        {
          id: 'm2',
          type: 'heading',
          level: 2,
          source: 'Methods & Statistical Analysis',
          translated: 'Phương pháp & Phân tích thống kê',
          edited: false
        },
        {
          id: 'm3',
          type: 'paragraph',
          source: 'We conducted a pragmatic cluster Randomized Controlled Trial across 12 tertiary intensive care units enrolling 4,820 adult patients [1]. Hazard ratios for 28-day all-cause mortality were estimated using a Cox proportional-hazards model adjusted for baseline SOFA scores, with statistical significance set at a two-sided p-value < 0.05.',
          translated: 'Chúng tôi tiến hành một Thử nghiệm lâm sàng ngẫu nhiên có đối chứng (RCT) thực hành theo cụm tại 12 khoa hồi sức tích cực tuyến cuối với 4,820 bệnh nhân trưởng thành [1]. Tỷ số nguy hại (Hazard Ratio) đối với tử vong do mọi nguyên nhân sau 28 ngày được ước lượng bằng mô hình Cox hiệu chỉnh theo điểm SOFA ban đầu, với mức ý nghĩa thống kê đặt tại p-value hai phía < 0.05.',
          edited: false
        },
        {
          id: 'm4',
          type: 'math',
          source: '$$h(t \\mid X) = h_0(t) \\exp\\left(\\beta_1 \\cdot \\mathrm{Alert} + \\beta_2 \\cdot \\mathrm{SOFA}_0\\right)$$',
          translated: '$$h(t \\mid X) = h_0(t) \\exp\\left(\\beta_1 \\cdot \\mathrm{Alert} + \\beta_2 \\cdot \\mathrm{SOFA}_0\\right)$$',
          edited: false
        },
        {
          id: 'm5',
          type: 'paragraph',
          source: 'In the intervention cohort, 28-day mortality was 14.8% compared with 18.1% in standard care (adjusted hazard ratio, 0.81; 95% CI, 0.71 to 0.93; p-value = 0.004) [2].',
          translated: 'Ở nhóm can thiệp, tỷ lệ tử vong sau 28 ngày là 14.8% so với 18.1% ở nhóm chăm sóc tiêu chuẩn (tỷ số nguy hại hiệu chỉnh đạt 0.81; khoảng tin cậy 95% từ 0.71 đến 0.93; p-value = 0.004) [2].',
          edited: false
        }
      ]
    },
    {
      id: 'doc-edu',
      title: 'Impact of Formative Assessment with Adaptive Feedback in STEM',
      folderId: 'education',
      sourceType: 'docx',
      sourceMeta: {
        fileName: 'STEM_Formative_Assessment_2026.docx',
        pages: 8,
        layout: 'single-column',
        citationId: 'Local DOCX'
      },
      sourceLang: 'en',
      targetLang: 'vi',
      domain: 'education',
      tone: 'formal',
      updatedAt: '2026-12-15T09:10:00Z',
      summary: {
        objective: 'Đo lường tác động của phản hồi thích ứng tích hợp trong đánh giá quá trình đối với năng lực giải quyết vấn đề và động lực tự học của sinh viên đại học khối ngành STEM.',
        methodology: 'Nghiên cứu bán thực nghiệm trên 312 sinh viên năm hai trong học kỳ 15 tuần, kết hợp phân tích phương sai hiệp biến (ANCOVA) và phỏng vấn bán cấu trúc.',
        findings: 'Nhóm sử dụng phản hồi thích ứng đạt mức tăng điểm trung bình cao hơn 0.64 độ lệch chuẩn (Cohen’s d = 0.64) và giảm 29% tỷ lệ bỏ dở bài tập thực hành.',
        limitations: 'Mẫu nghiên cứu tập trung tại hai trường đại học nghiên cứu lớn, cần mở rộng kiểm chứng ở các cơ sở đào tạo có hạ tầng số hạn chế hơn.',
        keywords: ['Formative Assessment', 'Adaptive Feedback', 'STEM Education', 'Self-Regulated Learning']
      },
      blocks: [
        {
          id: 'e1',
          type: 'title',
          source: 'Adaptive Formative Assessment and Self-Regulated Learning in Undergraduate STEM Courses',
          translated: 'Đánh giá quá trình thích ứng và năng lực tự điều chỉnh học tập trong các học phần STEM bậc đại học',
          edited: false
        },
        {
          id: 'e2',
          type: 'paragraph',
          source: 'Continuous Formative Assessment paired with timely scaffolding significantly strengthens conceptual transfer in introductory engineering and mathematics courses [1]. However, scaling personalized feedback in large-enrollment lectures remains an enduring pedagogical bottleneck.',
          translated: 'Đánh giá quá trình liên tục kết hợp với hỗ trợ giàn giáo (scaffolding) kịp thời giúp củng cố đáng kể khả năng chuyển giao khái niệm trong các học phần kỹ thuật và toán học đại cương [1]. Tuy nhiên, việc mở rộng phản hồi cá nhân hóa trong các lớp giảng đường đông sinh viên vẫn là một điểm nghẽn sư phạm dai dẳng.',
          edited: false
        }
      ]
    }
  ]
};

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORE_PATH)) {
    fs.writeFileSync(STORE_PATH, JSON.stringify(SEED_DATA, null, 2), 'utf8');
  }
}

function readStore() {
  ensureStore();
  try {
    const raw = fs.readFileSync(STORE_PATH, 'utf8');
    return JSON.parse(raw);
  } catch {
    fs.writeFileSync(STORE_PATH, JSON.stringify(SEED_DATA, null, 2), 'utf8');
    return JSON.parse(JSON.stringify(SEED_DATA));
  }
}

function writeStore(data) {
  ensureStore();
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), 'utf8');
}

module.exports = {
  readStore,
  writeStore,
  SEED_DATA
};
