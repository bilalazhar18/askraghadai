// The six official categories, kept identical to the CategoryCard rows the
// client manages on the homepage — these are reused wherever the AI or chat UI
// needs a short category label (system prompt, in-chat "browse categories"
// links, fallback messages).
//
// Updated after the client merged and renamed their sections:
//  - "Beauty, Perfumes & Makeup" + "Personal Care & Skincare" became the single
//    "Beauty & Personal Care", so the separate skincare id is retired and its
//    partners live under beauty.
//  - "Gifts & Seasonal Offers" is new, and holds 21 partners that were
//    previously being folded into the kitchen/lifestyle category for want of an
//    id of their own.
//
// The id "gift" (not "gifts") is deliberate: the homepage card the client
// created links to /chat?category=gift, and an id that does not match the link
// the site itself serves means that section's filter is silently ignored.
export const CATEGORIES = [
  { id: "fashion", nameEn: "Complete Fashion & Style", nameAr: "الأزياء والأناقة المتكاملة" },
  { id: "beauty", nameEn: "Beauty & Personal Care", nameAr: "الجمال والعناية الشخصية" },
  { id: "gift", nameEn: "Gifts & Seasonal Offers", nameAr: "الهدايا والعروض الموسمية" },
  { id: "home", nameEn: "Kitchen, lifestyle & Coffee World", nameAr: "المطبخ، أسلوب الحياة وعالم القهوة" },
  { id: "kids", nameEn: "Maternity, Kids & Baby care", nameAr: "الأمومة والطفولة والرضع" },
  { id: "travel", nameEn: "Smart Travel & Trips", nameAr: "السفر والرحلات الذكية" },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]["id"];

export function getCategoryLabel(id: string, locale: "en" | "ar") {
  const cat = CATEGORIES.find((c) => c.id === id);
  if (!cat) return id;
  return locale === "ar" ? cat.nameAr : cat.nameEn;
}
