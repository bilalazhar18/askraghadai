// Maps the client's human-readable category labels in the Google Sheet to the
// app's fixed internal category ids (see src/lib/categories.ts).
const SHEET_CATEGORY_TO_ID: Record<string, string> = {
  "complete fashion & style": "fashion",
  "beauty & personal care": "beauty",
  "gifts & seasonal offers": "gift",
  "kitchen, lifestyle & coffee world": "home",
  "maternity, kids & baby care": "kids",
  "smart travel & trips": "travel",

  // Previous names, kept so a row the client has not re-labelled yet still
  // resolves. Personal care merged into beauty, so both old headings point
  // there now.
  "beauty, perfumes & makeup": "beauty",
  "personal care & skincare": "beauty",

  // Wordings the client has actually typed into the sheet that are not one of
  // the six official names. An unrecognised label falls through to an invented
  // slug, and a row filed under an invented category can never be retrieved —
  // it is in the catalog, counted as active, and unreachable. Mapping the
  // variants keeps those rows working whether or not the labels get corrected.
  "lifestyle, electronics & gifts": "home",
  "kitchen, lifestyle & gifts": "home",
  "electronics & gifts": "home",
  "mother & baby care": "kids",
  "mothers & baby care": "kids",
  "kids & baby care": "kids",
  "personal care & cosmetics": "beauty",
  "fashion & style": "fashion",
  "beauty & perfumes": "beauty",
  "travel & trips": "travel",
};

const ID_TO_SHEET_CATEGORY: Record<string, string> = {
  fashion: "Complete Fashion & Style",
  beauty: "Beauty & Personal Care",
  gift: "Gifts & Seasonal Offers",
  home: "Kitchen, lifestyle & Coffee World",
  kids: "Maternity, Kids & Baby care",
  travel: "Smart Travel & Trips",
};

/**
 * Best-effort category for a label nobody has mapped by hand.
 *
 * The exact table above cannot keep up: the client renames categories in the
 * sheet whenever it suits them, and an unrecognised label used to become an
 * invented slug like "beauty-personal-care" — a category the app has no
 * concept of, so those rows were live, active, and unreachable by any search.
 * One rename silently removed 46 partners from the site.
 *
 * Matching on the words inside the label puts any reasonable wording into one
 * of the six. Order matters: "Maternity, Kids & Baby care" contains "care",
 * and "Beauty & Personal Care" contains "personal care", so the more specific
 * families are tested first.
 */
export function inferCategoryId(key: string): string | undefined {
  if (/baby|kid|child|infant|toddler|maternity|mother|nursery/.test(key)) return "kids";
  if (/travel|trip|tour|flight|hotel|holiday|entertainment|event|ticket|booking/.test(key)) return "travel";
  // "Personal care" and "pharmacy" belong with beauty, not skincare.
  //
  // This follows the client's own sheet, where the category is literally
  // "Beauty & Personal Care" — Eyewa, souKare and the perfume shops all sit
  // together there. When the affiliate import classified Admitad's "Personal
  // Care & Pharmacy" as skincare instead, it created a three-row skincare
  // category containing none of the partners a personal-care question wants,
  // and a search for contact lenses was answered from it — returning a photo
  // retouching service while Eyewa sat unreachable under beauty. Both sources
  // must land in the same bucket or the catalog is split down the middle.
  // Gifts before beauty and home: a gift shop's blurb mentions perfume and
  // homeware alike, and it belongs in the client's own Gifts section.
  if (/gifts?|seasonal|occasion|flower|celebration/.test(key)) return "gift";
  if (/beauty|perfume|fragrance|makeup|make-up|cosmetic|personal care|pharmacy|wellness|skincare|skin care|body care|hair care/.test(key)) {
    return "beauty";
  }
  if (/fashion|apparel|clothing|clothes|style|abaya|wear|footwear|shoe|jewel|shein/.test(key)) return "fashion";
  if (/kitchen|home|living|coffee|electronic|appliance|lifestyle|decor|furniture/.test(key)) return "home";
  return undefined;
}

export function sheetCategoryToId(label: string): string {
  const key = label.trim().toLowerCase();
  return (
    SHEET_CATEGORY_TO_ID[key] ??
    inferCategoryId(key) ??
    key.replace(/[^a-z0-9]+/g, "-")
  );
}

export function idToSheetCategory(id: string): string {
  return ID_TO_SHEET_CATEGORY[id] ?? id;
}
