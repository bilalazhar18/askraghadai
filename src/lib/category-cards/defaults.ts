export type CategoryCardSeed = {
  titleEn: string;
  titleAr: string;
  descriptionEn: string;
  descriptionAr: string;
  link: string;
  imageUrl: string;
  sortOrder: number;
};

/** Default homepage category cards seeded when the table is empty. */
export const DEFAULT_CATEGORY_CARDS: CategoryCardSeed[] = [
  {
    titleEn: "Complete Fashion & Style",
    titleAr: "الأزياء والأناقة المتكاملة",
    descriptionEn: "Expert recommendations for modern apparel, dresses, abayas, women's handbags and men's essentials.",
    descriptionAr: "توصيات متخصصة للأزياء والفساتين والعبايات والشنط النسائية ومستلزمات رجالية.",
    link: "/chat?category=fashion",
    imageUrl: "/images/categories/fashion.png",
    sortOrder: 1,
  },
  {
    titleEn: "Beauty, Perfumes & Makeup",
    titleAr: "الجمال والعطور والمكياج",
    descriptionEn: "Discover luxury perfumes, makeup, and beauty essentials.",
    descriptionAr: "اكتشف العطور الفاخرة والمكياج وأساسيات الجمال.",
    link: "/chat?category=beauty",
    imageUrl: "/images/categories/beauty.png",
    sortOrder: 2,
  },
  {
    titleEn: "Personal Care & Skincare",
    titleAr: "العناية الشخصية والبشرة",
    descriptionEn: "Smart consultations and advanced personal care solution.",
    descriptionAr: "استشارات ذكية وحلول متكاملة للعناية الشخصية والبشرة.",
    link: "/chat?category=skincare",
    imageUrl: "/images/categories/skincare.png",
    sortOrder: 3,
  },
  {
    titleEn: "Kitchen, Lifestyle & Coffee World",
    titleAr: "المطبخ، أسلوب الحياة وعالم القهوة",
    descriptionEn: "Smart recommendations for home decor, kitchenware, and specialty coffee gear.",
    descriptionAr: "استشارات ذكية لاختيار أدوات المطبخ والديكور ومستلزمات القهوة.",
    link: "/chat?category=home",
    imageUrl: "/images/categories/home.png",
    sortOrder: 4,
  },
  {
    titleEn: "Maternity, Kids & Baby Care",
    titleAr: "الأمومة والطفولة والرضع",
    descriptionEn: "Smart guidance and trusted essentials for your family.",
    descriptionAr: "استشارات ذكية واختيارات موثوقة لأمان عائلتك.",
    link: "/chat?category=kids",
    imageUrl: "/images/categories/kids.png",
    sortOrder: 5,
  },
  {
    titleEn: "Smart Travel & Trips",
    titleAr: "السفر والرحلات الذكية",
    descriptionEn: "Smart travel planning, hotel & flight booking, transfers, and trip essentials.",
    descriptionAr: "تخطيط ذكي للرحلات، حجوزات الفنادق والطيران والتنقلات ومستلزمات السفر.",
    link: "/chat?category=travel",
    imageUrl: "/images/categories/travel.png",
    sortOrder: 6,
  },
];
