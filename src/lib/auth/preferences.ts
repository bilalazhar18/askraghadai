import { CATEGORIES } from "@/lib/categories";

/**
 * What the site remembers about a shopper between visits.
 *
 * Deliberately small. Everything here is something the shopper stated in the
 * chat themselves — the sections they shop, where they buy from, the figure
 * they named, the language they wrote in. Nothing is inferred about them, and
 * nothing is stored that they did not say out loud, because this is saved on
 * a single tap at the end of a conversation and they will not have read a
 * privacy page first.
 */
export type ShopperPreferences = {
  /** Category ids, most recent first. */
  categories?: string[];
  /** ISO-2, as detected for the visit they saved from. */
  country?: string;
  /** The budget they last named, in `currency`. */
  budget?: number;
  currency?: string;
  locale?: "en" | "ar";
  /** ISO timestamp of the save, so a stale budget can be judged as stale. */
  savedAt?: string;
};

const VALID_CATEGORY_IDS = new Set<string>(CATEGORIES.map((c) => c.id));
const MAX_CATEGORIES = 6;

/**
 * Cleans whatever arrived over the wire into something safe to store.
 *
 * This is written to the database from a public endpoint, so it is treated as
 * hostile input: unknown keys are dropped rather than merged, categories must
 * be ids the site actually has, and the numbers are bounded. Returning null
 * for an empty result means "nothing worth saving" rather than writing an
 * empty object over something real.
 */
export function sanitizePreferences(input: unknown): ShopperPreferences | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const clean: ShopperPreferences = {};

  if (Array.isArray(raw.categories)) {
    const categories = raw.categories
      .map((c) => String(c ?? "").trim().toLowerCase())
      .filter((c) => VALID_CATEGORY_IDS.has(c));
    const unique = [...new Set(categories)].slice(0, MAX_CATEGORIES);
    if (unique.length > 0) clean.categories = unique;
  }

  const country = String(raw.country ?? "").trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(country)) clean.country = country;

  const budget = Number(raw.budget);
  // The same bounds parseBudget applies: below this it is a typo, above it is
  // not a shopping basket.
  if (Number.isFinite(budget) && budget >= 20 && budget <= 1_000_000) {
    clean.budget = Math.round(budget);
    const currency = String(raw.currency ?? "").trim().toUpperCase();
    if (/^[A-Z]{3}$/.test(currency)) clean.currency = currency;
  }

  if (raw.locale === "ar" || raw.locale === "en") clean.locale = raw.locale;

  if (Object.keys(clean).length === 0) return null;
  clean.savedAt = new Date().toISOString();
  return clean;
}

/**
 * Saved preferences as a line of context for the assistant.
 *
 * Phrased as background rather than instruction, and explicitly overridable:
 * a returning shopper who saved a fashion preference in March and asks about
 * a hotel today wants the hotel. Preferences that quietly narrowed a search
 * would be worse than not having them.
 */
export function describePreferences(
  prefs: ShopperPreferences | null,
  locale: "en" | "ar",
): string | undefined {
  if (!prefs) return undefined;

  const parts: string[] = [];
  if (prefs.categories?.length) {
    const names = prefs.categories
      .map((id) => CATEGORIES.find((c) => c.id === id))
      .filter(Boolean)
      .map((c) => (locale === "ar" ? c!.nameAr : c!.nameEn));
    if (names.length) parts.push(locale === "ar" ? `الأقسام: ${names.join("، ")}` : `sections: ${names.join(", ")}`);
  }
  if (prefs.budget && prefs.currency) {
    parts.push(
      locale === "ar"
        ? `ميزانية ذكرها سابقاً: ${prefs.budget} ${prefs.currency}`
        : `a budget they named before: ${prefs.budget} ${prefs.currency}`,
    );
  }
  if (parts.length === 0) return undefined;

  return locale === "ar"
    ? `\nهذا متسوّق عائد حفظ تفضيلاته (${parts.join(" — ")}). استخدمها كخلفية فقط: إن كان طلبه الحالي عن شيء آخر فاتبع طلبه الحالي ولا تعد به إلى تفضيلاته القديمة.`
    : `\nThis is a returning shopper who saved their preferences (${parts.join(" — ")}). Use it as background only: if what they are asking about today is something else, follow today's request and do not steer them back to what they saved.`;
}
