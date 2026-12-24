/**
 * Common academic terms the free on-device translators (Chrome 159 and Edge 159, checked 2026-12) render wrongly into
 * Vietnamese, with the standard Vietnamese term. They are held back from the engine and put in as written here; only
 * terms seen going wrong are listed. A user's glossary entry for the same term wins.
 */
export const EN_VI_TERM_FIXES = [
  ['transfer learning', 'học chuyển giao'],
  ['recurrent neural network', 'mạng nơ-ron hồi quy'],
  ['ablation study', 'nghiên cứu loại bỏ thành phần'],
  ['ablation studies', 'nghiên cứu loại bỏ thành phần'], // no "các": it would land after a number ("ba các …")
  ['state-of-the-art', 'tiên tiến nhất'],
  ['overfitting', 'quá khớp'],
  ['gradient descent', 'hạ gradient'],
  ['loss function', 'hàm mất mát'],
  ['loss functions', 'hàm mất mát'],
  ['feature extraction', 'trích xuất đặc trưng'],
  ['benchmark dataset', 'bộ dữ liệu chuẩn'],
  ['benchmark datasets', 'bộ dữ liệu chuẩn'],
  ['cross-validation', 'kiểm định chéo'],
  ['5-fold cross-validation', 'kiểm định chéo 5 lần'], // came out as "gấp 5 lần" once the term was held back
  ['10-fold cross-validation', 'kiểm định chéo 10 lần'],
  ['five-fold cross-validation', 'kiểm định chéo 5 lần'],
  ['ten-fold cross-validation', 'kiểm định chéo 10 lần'],
  ['odds ratio', 'tỷ số chênh'],
  ['hazard ratio', 'tỷ số nguy cơ'],
  ['systematic review', 'tổng quan hệ thống'],
  ['literature review', 'tổng quan tài liệu'],
  ['in-depth interview', 'phỏng vấn sâu'],
  ['in-depth interviews', 'phỏng vấn sâu'],
  ['exploratory factor analysis', 'phân tích nhân tố khám phá'],
  ['confirmatory factor analysis', 'phân tích nhân tố khẳng định'],
  ['multiple regression', 'hồi quy bội'],
  ['control group', 'nhóm đối chứng'],
  ['control groups', 'nhóm đối chứng'],
  ['inclusion criteria', 'tiêu chí lựa chọn'],
  ['adverse events', 'biến cố bất lợi'],
  ['response surface methodology', 'phương pháp bề mặt đáp ứng'],
  ['self-efficacy', 'niềm tin vào năng lực bản thân'],
  ['willingness to pay', 'sự sẵn lòng chi trả'],
  ['carbon footprint', 'dấu chân carbon'],
  ['antimicrobial activity', 'hoạt tính kháng khuẩn'],
  ['grounded theory', 'lý thuyết nền'],
  ['previous work', 'nghiên cứu trước đây'], // came out as "công việc trước đây"
  ['previous works', 'các nghiên cứu trước đây'],
  ['prior work', 'nghiên cứu trước đây'],
  ['future work', 'nghiên cứu trong tương lai'],
  ['median', 'trung vị'], // came out as "trung bình", which is the mean
  ['median nerve', 'dây thần kinh giữa'], // longer terms are matched first
  ['standard error', 'sai số chuẩn'],
  ['standard errors', 'sai số chuẩn'],
  ['interquartile range', 'khoảng tứ phân vị'],
  ['precision and recall', 'độ chuẩn xác và độ phủ'],
  ['study population', 'quần thể nghiên cứu'],
  ['goodness of fit', 'độ phù hợp'],
  ['goodness-of-fit', 'độ phù hợp'],
  ['each item', 'mỗi mục'],
  ['further research is warranted', 'cần có thêm nghiên cứu'],
  ['further studies are warranted', 'cần có thêm các nghiên cứu'],
  ['economies of scale', 'lợi thế kinh tế theo quy mô'], // came out as "nền kinh tế theo quy mô"
  ['barrel vault', 'vòm trụ'], // came out as "hầm thùng"
  ['barrel vaults', 'vòm trụ'],
  ['extrados', 'lưng vòm'], // left in English, or "ngoại tuyến"
  ['intrados', 'bụng vòm'],
  ['saliency map', 'bản đồ độ nổi bật'],
  ['saliency maps', 'bản đồ độ nổi bật'],
  ['saliency', 'độ nổi bật'], // came out as "độ mặn" (saltiness)
  ['patch matching', 'so khớp mảnh ảnh'], // came out as "bản vá" (a software patch)
  ['discriminative power', 'khả năng phân biệt'], // came out as "phân biệt đối xử"
  ['nonweight bearing', 'không chịu trọng lượng'],
  ['non-weight bearing', 'không chịu trọng lượng'],
  ['non-weight-bearing', 'không chịu trọng lượng'],
  ['distal femoral physis', 'sụn tiếp hợp đầu dưới xương đùi'], // came out as "vật lý"; "physis" alone lands after its modifiers
  ['train and test splits', 'tập huấn luyện và tập kiểm tra'], // came out as "các phân chia đào tạo và thử nghiệm"
  ['training and test sets', 'tập huấn luyện và tập kiểm tra'],
  ['training and testing sets', 'tập huấn luyện và tập kiểm tra'],
  ['training set', 'tập huấn luyện'],
  ['training sets', 'tập huấn luyện'],
  ['test set', 'tập kiểm tra'], // came out as "bộ thử nghiệm"
  ['test sets', 'tập kiểm tra'],
  ['validation set', 'tập kiểm định'],
  ['validation sets', 'tập kiểm định']
].map(([source, target]) => ({ source, target, mode: 'fixed' }));
