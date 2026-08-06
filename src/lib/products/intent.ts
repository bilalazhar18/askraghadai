import type { CategoryId } from "@/lib/categories";

const CATEGORY_KEYWORDS: Record<CategoryId, string[]> = {
  fashion: [
    "abaya",
    "abayas",
    "fashion",
    "dress",
    "modest",
    "outfit",
    "clothing",
    "clothes",
    "namshi",
    "vogacloset",
    "mashlah",
    "mashlahs",
    "bisht",
    // Traditional menswear, in the spellings shoppers actually type as well
    // as the ones the sheet uses in its Keyword_Tags.
    "thobe",
    "thoub",
    "dishdasha",
    "kandura",
    "shemagh",
    "ghutra",
    "qutrah",
    "ثوب",
    "ثياب",
    "شماغ",
    "غترة",
    "عقال",
    "فستان",
    "فساتين",
    // Everyday garments. Without these a request as plain as "pants" resolved
    // to no category at all, so the assistant was never required to search and
    // answered with clarifying questions instead of stores.
    "pants",
    "trousers",
    "jeans",
    "denim",
    "shorts",
    "skirt",
    "shirt",
    "t-shirt",
    "tshirt",
    "blouse",
    "sweater",
    "hoodie",
    "cardigan",
    "jacket",
    "coat",
    "blazer",
    "suit",
    "socks",
    "underwear",
    "pyjamas",
    "sportswear",
    "activewear",
    "بنطلون",
    "بنطال",
    "جينز",
    "شورت",
    "تنورة",
    "قميص",
    "تيشيرت",
    "بلوزة",
    "سترة",
    "جاكيت",
    "معطف",
    "بدلة",
    "كنزة",
    "جوارب",
    "بيجاما",
    "jewelry",
    "handbag",
    "shoes",
    "sneakers",
    "watch",
    "sunglasses",
    "عباية",
    "عبايات",
    "أزياء",
    "ازياء",
    "موضة",
    "فستان",
    "ملابس",
    "عباءة",
    "مشلح",
    "بشت",
    "مجوهرات",
    "حقيبة",
    "حذاء",
    "ساعة",
    "نظارة شمسية",
  ],
  beauty: [
    "perfume",
    "perfumes",
    "makeup",
    "scent",
    "fragrance",
    "cologne",
    "beauty",
    "oud",
    "عطر",
    "عطور",
    "مكياج",
    "جمال",
    "بخور",
    "عود",
    "اريد عطر",
    "أريد عطر",
    // Personal care merged into Beauty when the client combined the two
    // sections, so skincare and eye-care wording resolves here now.

    "skincare",
    "skin care",
    "cream",
    "serum",
    "moistur",
    "cleanser",
    "lotion",
    "body care",
    "body wash",
    "shower gel",
    "sunscreen",
    "facial",
    // Personal Care carries the eye-care partners (Eyewa, and a lenses/eye
    // care subcategory). "sunglasses" stays in fashion, so only the medical
    // and contact-lens wording routes here.
    "lens",
    "lenses",
    "contact lens",
    "eye care",
    "عدسات",
    "عدسات لاصقة",
    "بشرة",
    "عناية بالبشرة",
    "كريم",
    "روتين",
    "سيروم",
    "لوشن",
    "غسول",
  ],
  home: [
    "home",
    "kitchen",
    "kitchenware",
    "decor",
    "furniture",
    "noon",
    // "Kitchen, lifestyle & Coffee World" — coffee is a headline part of this
    // category and the catalog stocks it (Coffee Break, Microlot Roastery),
    // so it must be matchable here.
    "coffee",
    "espresso",
    "barista",
    "roastery",
    "appliance",
    "appliances",
    // "Kitchen, lifestyle & Coffee World" is also where the sheet files
    // electronics, mobiles and gaming keys. Bare "games" is deliberately left
    // out — it reads as children's toys just as readily, and the kids
    // category has its own partners for that.
    "electronics",
    "mobile",
    "mobiles",
    "smartphone",
    "laptop",
    "gaming",
    "إلكترونيات",
    "الكترونيات",
    "جوال",
    "جوالات",
    "لابتوب",
    "منزل",
    "مطبخ",
    "ديكور",
    "أثاث",
    "اثاث",
    "قهوة",
    "كوفي",
    "إسبريسو",
    "اسبريسو",
  ],
  // The client's own "Gifts & Seasonal Offers" section. Its 21 partners were
  // being folded into the kitchen category for want of an id, so a gift
  // request competed against coffee roasters.
  gift: [
    "gift",
    "gifts",
    "present",
    "occasion",
    "anniversary",
    "birthday",
    "flowers",
    "bouquet",
    "seasonal",
    "هدية",
    "هدايا",
    "مناسبة",
    "عيد ميلاد",
    "ذكرى",
    "ورد",
    "زهور",
    "باقة",
  ],
  kids: [
    "baby",
    "kids",
    "kid",
    "child",
    "children",
    "toddler",
    "newborn",
    "infant",
    // Infant gear, by the words a parent actually types. Without these a
    // newborn checklist scattered: "car seat" scored nothing in kids and
    // landed in gifts, "nappies" matched no category at all and returned no
    // partner, and the shopper was told the item was unavailable while
    // Mothercare sat in the same reply.
    "stroller",
    "pram",
    "pushchair",
    "buggy",
    "car seat",
    "cot",
    "crib",
    "bassinet",
    "nappies",
    "nappy",
    "diaper",
    "diapers",
    "pacifier",
    "teether",
    "high chair",
    "baby monitor",
    "breast pump",
    "sterilizer",
    "steriliser",
    "swaddle",
    "عربة أطفال",
    "عربية أطفال",
    "مقعد سيارة",
    "كرسي سيارة",
    "سرير أطفال",
    "مهد",
    "حفاضات",
    "حفاض",
    "رضاعة",
    "شفاط حليب",
    "مولود",
    "حديث الولادة",
    "لهاية",
    "كرسي طعام",
    "أطفال",
    "اطفال",
    "رضع",
    "طفل",
    "مستلزمات الأطفال",
  ],
  travel: [
    "hotel",
    "hotels",
    "flight",
    "flights",
    "travel",
    "trip",
    "booking",
    "dubai",
    "vacation",
    "itinerary",
    "eSIM",
    "esim",
    // The travel category is the widest in the sheet (21 partners across 21
    // subcategories), and most of what it stocks is not a flight or a hotel:
    // transfers, insurance, yacht charter, attraction tickets, tour guides,
    // holiday homes, trains and buses. None of those words routed anywhere,
    // so they fell through to a catalog-wide search and competed against
    // every unrelated store instead of the 21 that actually serve them.
    "transfer",
    "transfers",
    "airport",
    "insurance",
    "tour",
    "tours",
    "excursion",
    "activities",
    "attraction",
    "attractions",
    "landmark",
    "sightseeing",
    "guide",
    "yacht",
    "boat",
    "cruise",
    "train",
    "bus",
    "resort",
    "holiday home",
    "رحلة",
    "سفر",
    "فندق",
    "فنادق",
    "طيران",
    "حجز",
    "سياحة",
    "تذاكر",
    "دبي",
    "بوكينج",
    "مطار",
    "تأمين سفر",
    "جولة",
    "جولات",
    "معالم",
    "مرشد",
    "يخت",
    "قارب",
    "قطار",
    "حافلة",
    "منتجع",
    "فعاليات",
    "أنشطة",
  ],
};

function normalizeForMatch(text: string) {
  return text
    .toLowerCase()
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[\u064B-\u065F]/g, "")
    .trim();
}

/** Score how well a query matches a product category (higher = better). */
export function scoreCategoryMatch(query: string, category: CategoryId): number {
  const normalized = normalizeForMatch(query);
  const raw = query.trim();
  let score = 0;

  for (const keyword of CATEGORY_KEYWORDS[category]) {
    const kw = normalizeForMatch(keyword);
    if (normalized.includes(kw) || raw.includes(keyword)) {
      score += kw.length >= 4 ? 2 : 1;
    }
  }

  return score;
}

/**
 * Pick the best category for a query. What the query's own words say always
 * wins — the page the user happens to be browsing (explicitCategory) is only
 * a fallback for when the query itself is too generic to resolve anything
 * (e.g. "recommend something nice" on the Beauty page). Without this
 * priority, a user on the Fashion page asking about "a hotel in Paris" would
 * get fashion results force-matched onto an unrelated travel request.
 */
/**
 * Words that settle a category argument outright.
 *
 * "Baby clothes" scores in fashion through "clothes" and in kids through
 * "baby", and the tie was broken by declaration order — so a newborn
 * checklist asked for baby clothes and was shown Puma and Scotch & Soda.
 * Whoever the item is for decides the section it belongs to, whatever the
 * noun attached to it.
 */
const DECISIVE_MARKERS: { pattern: RegExp; category: CategoryId }[] = [
  {
    pattern: /\b(baby|babies|newborn|infant|toddler|nursery)\b|رضيع|رضع|مولود|حديث الولادة|أطفال رضع/i,
    category: "kids",
  },
];

export function resolveProductCategory(
  query: string,
  explicitCategory?: string,
): CategoryId | undefined {
  const validIds = Object.keys(CATEGORY_KEYWORDS) as CategoryId[];

  const decisive = DECISIVE_MARKERS.find((m) => m.pattern.test(query));
  if (decisive) return decisive.category;

  let best: CategoryId | undefined;
  let bestScore = 0;

  for (const category of validIds) {
    const score = scoreCategoryMatch(query, category);
    if (score > bestScore) {
      bestScore = score;
      best = category;
    }
  }

  if (bestScore > 0) return best;

  if (explicitCategory && validIds.includes(explicitCategory as CategoryId)) {
    return explicitCategory as CategoryId;
  }

  return undefined;
}
