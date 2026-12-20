/**
 * Comprehensive Academic Discipline Taxonomy (OECD FOS / Scopus ASJC / MOET Groups)
 * Organized into 8 major discipline clusters + Multidisciplinary Auto.
 */
export const ACADEMIC_DOMAIN_GROUPS = [
  {
    id: 'multidisciplinary',
    label: 'Đa ngành & Tự động',
    items: [
      {
        id: 'general',
        label: 'Đa ngành / Tự động theo ngữ cảnh',
        en: 'Multidisciplinary & General Academic Research (auto-detect field terminology from context)'
      }
    ]
  },
  {
    id: 'computing-it',
    label: '1. Khoa học Máy tính, CNTT & Dữ liệu',
    items: [
      {
        id: 'cs-ai',
        label: 'Công nghệ thông tin & Trí tuệ nhân tạo (AI / ML)',
        en: 'Computer Science, Artificial Intelligence & Machine Learning'
      },
      {
        id: 'data-science',
        label: 'Khoa học dữ liệu & Thống kê ứng dụng',
        en: 'Data Science, Big Data Analytics & Applied Statistics'
      },
      {
        id: 'cv-nlp',
        label: 'Thị giác máy tính, NLP & Robotics',
        en: 'Computer Vision, Natural Language Processing & Robotics'
      },
      {
        id: 'cybersecurity',
        label: 'An toàn thông tin, Mạng & Hệ thống phân tán',
        en: 'Cybersecurity, Computer Networks, Cloud & Distributed Systems'
      },
      {
        id: 'software-eng',
        label: 'Kỹ thuật phần mềm & Hệ thống thông tin',
        en: 'Software Engineering, Databases & Information Systems'
      }
    ]
  },
  {
    id: 'natural-sciences',
    label: '2. Khoa học Tự nhiên & Toán học',
    items: [
      {
        id: 'mathematics',
        label: 'Toán học thuần túy & Toán ứng dụng',
        en: 'Pure Mathematics, Applied Mathematics & Optimization'
      },
      {
        id: 'physics',
        label: 'Vật lý học, Quang học & Thiên văn học',
        en: 'Physics, Photonics, Quantum Mechanics & Astronomy'
      },
      {
        id: 'chemistry',
        label: 'Hóa học (Hữu cơ, Vô cơ, Phân tích, Hóa lý)',
        en: 'Chemistry (Organic, Inorganic, Analytical & Physical Chemistry)'
      },
      {
        id: 'biology',
        label: 'Sinh học phân tử, Di truyền & Công nghệ sinh học',
        en: 'Molecular Biology, Genetics, Microbiology & Biotechnology'
      },
      {
        id: 'earth-env',
        label: 'Khoa học Trái đất, Khí hậu & Môi trường',
        en: 'Earth Sciences, Geology, Climate & Environmental Science'
      }
    ]
  },
  {
    id: 'engineering-tech',
    label: '3. Kỹ thuật, Công nghệ & Kiến trúc',
    items: [
      {
        id: 'engineering',
        label: 'Kỹ thuật tổng hợp & Vật lý kỹ thuật',
        en: 'General Engineering & Applied Engineering Physics'
      },
      {
        id: 'electrical-eng',
        label: 'Kỹ thuật Điện, Điện tử & Viễn thông',
        en: 'Electrical, Electronic, Semiconductor & Telecommunications Engineering'
      },
      {
        id: 'mechanical-eng',
        label: 'Kỹ thuật Cơ khí, Cơ điện tử & Tự động hóa',
        en: 'Mechanical Engineering, Mechatronics, Control & Automation'
      },
      {
        id: 'materials-chem-eng',
        label: 'Khoa học Vật liệu, Kỹ thuật Hóa học & Nano',
        en: 'Materials Science, Chemical Engineering & Nanotechnology'
      },
      {
        id: 'civil-arch',
        label: 'Kỹ thuật Xây dựng, Giao thông & Kiến trúc — Đô thị',
        en: 'Civil Engineering, Transportation, Architecture & Urban Planning'
      },
      {
        id: 'energy-aero',
        label: 'Năng lượng tái tạo, Hàng không & Vũ trụ',
        en: 'Renewable Energy, Power Systems & Aerospace Engineering'
      },
      {
        id: 'textile-garment',
        label: 'Dệt may, Thời trang & Công nghiệp da giày',
        en: 'Textile, Garment, Fashion & Footwear Industry'
      }
    ]
  },
  {
    id: 'health-medical',
    label: '4. Khoa học Sức khỏe & Y sinh',
    items: [
      {
        id: 'biomed',
        label: 'Y sinh học & Y học lâm sàng',
        en: 'Biomedical Sciences & Clinical Medicine'
      },
      {
        id: 'pharmacy',
        label: 'Dược học, Dược lý & Độc chất học',
        en: 'Pharmacy, Pharmacology, Toxicology & Drug Discovery'
      },
      {
        id: 'public-health',
        label: 'Y tế công cộng, Dịch tễ học & Dinh dưỡng',
        en: 'Public Health, Epidemiology, Preventive Medicine & Nutrition'
      },
      {
        id: 'neuroscience',
        label: 'Khoa học Thần kinh & Tâm thần học',
        en: 'Neuroscience, Neurology & Psychiatry'
      },
      {
        id: 'nursing-dentistry',
        label: 'Điều dưỡng, Răng Hàm Mặt & Phục hồi chức năng',
        en: 'Nursing, Dentistry & Rehabilitation Sciences'
      }
    ]
  },
  {
    id: 'agriculture-food',
    label: '5. Nông nghiệp, Lâm nghiệp & Thực phẩm',
    items: [
      {
        id: 'agriculture',
        label: 'Nông học, Khoa học Cây trồng & Bảo vệ thực vật',
        en: 'Agronomy, Crop Science, Soil Science & Plant Protection'
      },
      {
        id: 'veterinary',
        label: 'Chăn nuôi, Thú y & Nuôi trồng Thủy sản',
        en: 'Animal Science, Veterinary Medicine & Aquaculture'
      },
      {
        id: 'food-science',
        label: 'Công nghệ Thực phẩm & Sau thu hoạch',
        en: 'Food Science, Food Engineering & Post-Harvest Technology'
      },
      {
        id: 'forestry',
        label: 'Lâm nghiệp, Sinh thái & Quản lý tài nguyên',
        en: 'Forestry, Ecology & Natural Resource Management'
      }
    ]
  },
  {
    id: 'economics-business',
    label: '6. Kinh tế, Kinh doanh & Quản lý',
    items: [
      {
        id: 'economics',
        label: 'Kinh tế học, Kinh tế lượng & Chính sách kinh tế',
        en: 'Economics, Econometrics & Economic Policy'
      },
      {
        id: 'finance-banking',
        label: 'Tài chính, Ngân hàng & Kế toán — Kiểm toán',
        en: 'Finance, Banking, Accounting & Auditing'
      },
      {
        id: 'business-mgmt',
        label: 'Quản trị kinh doanh, Marketing & Chuỗi cung ứng',
        en: 'Business Administration, Marketing, Operations & Supply Chain Management'
      },
      {
        id: 'tourism-hospitality',
        label: 'Du lịch, Dịch vụ & Quản trị khách sạn',
        en: 'Tourism, Hospitality & Service Management'
      },
      {
        id: 'real-estate',
        label: 'Bất động sản & Quản lý tài sản',
        en: 'Real Estate, Property Development & Asset Management'
      },
      {
        id: 'trade-logistics',
        label: 'Xuất nhập khẩu, Thương mại quốc tế & Logistics',
        en: 'Import-Export, International Trade & Logistics'
      }
    ]
  },
  {
    id: 'social-education-law',
    label: '7. Khoa học Xã hội, Giáo dục & Pháp luật',
    items: [
      {
        id: 'education',
        label: 'Khoa học Giáo dục, Sư phạm & EdTech',
        en: 'Educational Sciences, Pedagogy & Educational Technology (EdTech)'
      },
      {
        id: 'psychology',
        label: 'Tâm lý học & Khoa học nhận thức',
        en: 'Psychology, Behavioral & Cognitive Sciences'
      },
      {
        id: 'law',
        label: 'Luật học, Khoa học Chính trị & Chính sách công',
        en: 'Law, Legal Studies, Political Science & Public Policy'
      },
      {
        id: 'sociology',
        label: 'Xã hội học, Nhân học & Công tác xã hội',
        en: 'Sociology, Anthropology, Demography & Social Work'
      },
      {
        id: 'media-comm',
        label: 'Báo chí, Truyền thông & Quan hệ quốc tế',
        en: 'Journalism, Media, Communication Studies & International Relations'
      }
    ]
  },
  {
    id: 'humanities-arts',
    label: '8. Nhân văn, Ngôn ngữ & Nghệ thuật',
    items: [
      {
        id: 'linguistics',
        label: 'Ngôn ngữ học, Dịch thuật & Giảng dạy ngoại ngữ (L2)',
        en: 'Linguistics, Translation Studies & Second Language Acquisition (TESOL / L2)'
      },
      {
        id: 'literature-culture',
        label: 'Văn học, Văn hóa học & Nghiên cứu khu vực',
        en: 'Literature, Cultural Studies & Area Studies'
      },
      {
        id: 'history-philosophy',
        label: 'Lịch sử, Khảo cổ học, Triết học & Tôn giáo',
        en: 'History, Archaeology, Philosophy, Ethics & Religious Studies'
      },
      {
        id: 'arts-design',
        label: 'Nghệ thuật, Thiết kế, Âm nhạc & Điện ảnh',
        en: 'Fine Arts, Design, Musicology & Film Studies'
      }
    ]
  }
];

export const DOMAIN_LABELS = Object.fromEntries(
  ACADEMIC_DOMAIN_GROUPS.flatMap((g) => g.items.map((it) => [it.id, it.label]))
);

export const DOMAIN_NAMES = Object.fromEntries(
  ACADEMIC_DOMAIN_GROUPS.flatMap((g) => g.items.map((it) => [it.id, `${it.en} (${it.label})`]))
);

export function getDomainLabel(id) {
  return DOMAIN_LABELS[id] || DOMAIN_LABELS.general;
}

export function buildDomainOptgroupsHtml(escapeFn = (s) => s) {
  return ACADEMIC_DOMAIN_GROUPS.map(
    (group) =>
      `<optgroup label="${escapeFn(group.label)}">${group.items
        .map((it) => `<option value="${escapeFn(it.id)}">${escapeFn(it.label)}</option>`)
        .join('')}</optgroup>`
  ).join('');
}
