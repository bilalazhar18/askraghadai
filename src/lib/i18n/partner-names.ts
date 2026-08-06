/**
 * Arabic names for the affiliate partners.
 *
 * Arabic is the site's primary language, and every one of the 277 partners was
 * showing an English name on it. The cause was the sheet: it has a single
 * "Item Name" column in English, and the sync wrote that value into BOTH
 * nameEn and nameAr on every pull, so anything Arabic was overwritten within
 * minutes of being set.
 *
 * Three sources, in order of authority:
 *
 *   1. The client's sheet. An "Item Name (AR)" column overrides everything —
 *      it is his catalogue and his wording.
 *   2. CURATED below. Hand-checked, for names where a machine would guess
 *      wrong: brands with an established Arabic spelling (نمشي, أمازون), and
 *      Arabic names that reached the sheet romanised and need restoring rather
 *      than transliterating — "Alfakhama" is الفخامة, not "ألفاخاما", and
 *      "Ra7t Qlb" is راحة قلب written in chat Arabic.
 *   3. partner-names.generated.json, produced by scripts/generate-arabic-names.ts.
 *
 * Everything falls back to the English name, which is what a shopper would see
 * on the partner's own storefront anyway.
 */
import generated from "./partner-names.generated.json";

/**
 * Names checked by hand. Keys are matched loosely (case, punctuation and
 * spacing are ignored) so "Amazon (Perfumes)" and "Amazon Perfumes" both hit.
 */
const CURATED: Record<string, string> = {
  // Global brands with a settled Arabic spelling.
  amazon: "أمازون",
  "amazon perfumes": "أمازون — عطور",
  "amazon home": "أمازون — المنزل",
  "amazon kids": "أمازون — الأطفال",
  "amazon fashion": "أمازون — أزياء",
  "amazon beauty": "أمازون — الجمال",
  "amazon deals": "أمازون — عروض",
  noon: "نون",
  "noon ksa": "نون السعودية",
  "noon homepage ksa": "نون السعودية",
  "noon uae": "نون الإمارات",
  namshi: "نمشي",
  booking: "بوكينج",
  agoda: "أجودا",
  "agoda hotels": "فنادق أجودا",
  trip: "تريب",
  "trip com": "تريب دوت كوم",
  kiwi: "كيوي",
  airalo: "إيرالو",
  "airalo esim": "إيرالو — شرائح eSIM",
  saily: "سيلي",
  "saily esim": "سيلي — شرائح eSIM",
  tiqets: "تيكتس",
  kkday: "كي كي داي",
  "12go": "12جو",
  gettransfer: "جيت ترانسفر",
  airhelp: "إير هيلب",
  tripster: "تريبستر",
  "radical storage": "راديكال ستوريج",
  "rove hotels": "فنادق روف",
  bloomingdales: "بلومينغديلز",
  "bloomingdale s": "بلومينغديلز",
  miniso: "مينيسو",
  samsung: "سامسونج",
  diesel: "ديزل",
  dkny: "دي كي إن واي",
  "g star raw": "جي ستار رو",
  "scotch soda": "سكوتش أند صودا",
  "mamas papas": "ماماز آند باباز",
  "sharaf dg": "شرف دي جي",
  eyewa: "آيوا",
  patpat: "بات بات",
  stylevana: "ستايلفانا",
  chicme: "تشيك مي",
  vogacloset: "فوجا كلوزيت",
  justfashionnow: "جست فاشن ناو",
  jashanmal: "جاشنمال",
  "jashanmal uae": "جاشنمال الإمارات",
  vperfumes: "في بيرفيومز",
  perfumeco: "بيرفيوم كو",
  "cafe britt saudi": "كافيه بريت السعودية",

  // Arabic names that arrived romanised. Restored, not transliterated.
  nazih: "نزيه",
  alfakhama: "الفخامة",
  selsal: "سلسال",
  zukhrf: "زخرف",
  shmoool: "شمول",
  "ra7t qlb": "راحة قلب",
  "alhawan market": "متجر الهوان",
  "asghar ali official store": "متجر أصغر علي",
  "oud lugain": "عود لجين",
  "nad gifts": "ناد للهدايا",
  "jawan one": "جوان ون",
  "bshti luxury men s bisht": "بشتي — بشوت رجالية فاخرة",
  "abaya amol": "عباية أمل",
  "my scarf abayas": "ماي سكارف — عبايات",
  "alam alhazazy": "عالم الحزازي",
  "makeup station": "ميك أب ستيشن",
  "hi beauty": "هاي بيوتي",
  "jod beauty": "جود بيوتي",
  "tiggo beauty": "تيجو بيوتي",
  beautys4u: "بيوتيز فور يو",
  "silky skin": "سيلكي سكين",
  "pure n bio": "بيور آند بايو",
  unicare: "يوني كير",
  "rawaj care": "رواج كير",
  "lush flowers": "لَش للورود",
  "ward balloon dima roses": "ورد وبالون | ديما روزز",
  "al ora": "الأورا",
  "al holi": "الحولي",
  iorchida: "أوركيدا",
  leshosa: "ليشوسا",
  plazash: "بلازاش",
  "haa store": "متجر ها",
  "fikrah store": "متجر فكرة",
  "first life men s supplies": "فيرست لايف — مستلزمات رجالية",
  "b mart": "بي مارت",
  iselect: "آي سيليكت",
  "urban artizan": "أوربان أرتيزان",
  "blends home decor": "بلندز لديكور المنزل",
  "nature s treasure oil": "كنز الطبيعة للزيوت",
  "microlot specialty coffee roastery": "مايكرولوت لتحميص القهوة المختصة",
  "smw royal luxury store": "إس إم دبليو — متجر رويال الفاخر",
  "element ksa": "إلمنت السعودية",
  lolo: "لولو",
  fatio: "فاتيو",
  shantatii: "شنطتي",
  "hawilin kamilin": "حويلين كاملين",
  "gifts rf": "هدايا آر إف",
  "visa collection": "فيزا كوليكشن",
  "event tickets": "تذاكر الفعاليات",
  perfumes: "عطور",
  "travel insurer": "تأمين السفر",
  "ekta insurance": "إكتا للتأمين",
  "searadar yacht booking": "سي رادار لحجز اليخوت",
  searadar: "سي رادار",
  klook: "كلوك",
  "spring feeling": "سبرينج فيلينج",
  "h m": "إتش آند إم",
};

/**
 * Brands that stay in Latin script on purpose.
 *
 * Not every name has an Arabic form worth writing. These are written in Latin
 * even in Arabic copy, and a phonetic spelling of them ("دي إتش جيت") is a
 * name no shopper would recognise or search for. Listed explicitly so a future
 * run of the generator does not keep retrying them.
 */
export const LATIN_BY_DESIGN = new Set(["viagogo", "dhgate", "cdkeys", "retouch4me", "onf"]);

/** Case, punctuation and spacing are noise when matching a brand name. */
function normalize(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, " ")
    .trim();
}

const GENERATED = generated as Record<string, string>;

/**
 * The Arabic name for a partner, or null when we have none.
 *
 * Null rather than a transliteration guess: an English brand name is a name a
 * Saudi shopper will recognise on the storefront, whereas a mangled Arabic
 * spelling of it is a name that exists nowhere.
 */
export function localizePartnerName(nameEn: string): string | null {
  const key = normalize(nameEn);
  if (!key) return null;
  return CURATED[key] ?? GENERATED[key] ?? null;
}

/** Every hand-checked name, for the generator to skip. */
export function curatedKeys(): Set<string> {
  return new Set(Object.keys(CURATED));
}

export { normalize as normalizePartnerKey };
