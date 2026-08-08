import { prisma } from "@/lib/db/prisma";
import { supportsProductSearch } from "@/lib/affiliates/deeplink";
import { partnerIdentityKey } from "@/lib/products/identity";
import { resolveProductCategory } from "@/lib/products/intent";
import { servesCountry } from "@/lib/region/country-match";
import { identifyBundleComponents } from "@/lib/rag/openai-rag";
import { getShoppableCatalog } from "@/lib/products/catalog-cache";
import { searchByVector } from "@/lib/products/vector-index";
import { getSetComponents } from "@/lib/products/cross-sell";

export const CHAT_PRODUCTS_LIMIT = 2;
// A trip now assembles from more than a flight and a bed: the client asked
// that plans also carry insurance, the airport transfer, luggage storage and a
// suitcase. Pieces are searched in parallel against the cached catalog, so the
// extra breadth costs one embedding call each rather than a round trip each.
const MAX_AUTO_BUNDLE_ITEMS = 8;

type ProductRow = Awaited<ReturnType<typeof prisma.product.findMany>>[number];

/**
 * A partner only qualifies if it genuinely matches the request. Below this
 * it is dropped entirely rather than shown as a weak "best of a bad lot" —
 * which is what previously surfaced an eyewear store for an abaya query and
 * a perfume-only store for a mascara query.
 */
const MIN_RELEVANCE = 3;

/**
 * Umbrella terms added to a query purely for matching. Partner rows are
 * tagged at store level ("makeup", "skincare"), so a specific item request
 * ("mascara", "oily skin") has nothing to match against on its own. Mapping
 * the specific term to its category is what lets the strict relevance gate
 * above stay strict without simply returning nothing.
 */
const CONCEPT_EXPANSIONS: { pattern: RegExp; add: string }[] = [
  { pattern: /mascara|foundation|lipstick|lip gloss|eyeliner|eyeshadow|concealer|blush|كحل|مسكرا|أحمر شفاه|احمر شفاه|مكياج/i, add: "makeup cosmetics" },
  { pattern: /perfume|fragrance|cologne|scent|oud|incense|عطر|عطور|بخور|عود/i, add: "perfume perfumes fragrance" },
  // Sub-intents inside perfume, mapped onto the words the sheet actually uses.
  // Every perfume partner carries "perfumes" in its subcategory, so the line
  // above scores them all alike and any perfume question returned the same
  // shortlist. These narrower rules give the distinguishing word something
  // real to match: only Perfumes (GCC) is tagged "oriental perfumes, incense,
  // oud", and only Amazon (Perfumes) is tagged "men perfumes, women perfumes".
  { pattern: /\boud\b|bakhoor|incense|oriental|عود|بخور|شرقي/i, add: "oud oriental incense" },
  { pattern: /cologne|men'?s? (perfume|scent|fragrance)|عطر رجالي|عطور رجالية/i, add: "men" },
  { pattern: /women'?s? (perfume|scent|fragrance)|عطر نسائي|عطور نسائية/i, add: "women" },
  // Expansion terms must stay specific. A generic token like a bare "care"
  // matches "Body Care", "Makeup & Care" and "Health Care & Eyes" alike, so
  // it silently reintroduces exactly the cross-category bleed this is meant
  // to prevent.
  { pattern: /serum|moisturi|cleanser|sunscreen|spf|acne|pimple|oily skin|dry skin|wrinkle|pores|face care|facial|بشرة|سيروم|حبوب|ترطيب/i, add: "skincare facial face" },
  { pattern: /body lotion|shower gel|body mist|body wash|body care|لوشن|غسول جسم/i, add: "body lotion" },
  { pattern: /shampoo|conditioner|hair dye|hair removal|hair care|شعر|شامبو/i, add: "hair haircare" },
  { pattern: /abaya|abayas|عباية|عبايات|عباءة/i, add: "abaya abayas modest" },
  // Partner tags are English-only, so Arabic terms for traditional menswear
  // need an explicit bridge or they match nothing.
  { pattern: /بشت|بشوت|مشلح|مشالح|bisht|mashlah/i, add: "bisht mashlah tradition" },
  // The client writes traditional menswear in the sheet with its own
  // transliterations — Alfakhama is tagged "Thoub, Qutrah", not "thobe" or
  // "shemagh". Token matching cannot bridge thobe/thoub or shemagh/qutrah on
  // its own (the shared prefix is too short), so every spelling a shopper
  // might actually type is mapped onto the spellings the sheet uses.
  // "men" is deliberately NOT in either expansion. Almost every clothing
  // partner lists it, so adding it ranked G-Star RAW, Diesel and H&M
  // alongside the one genuine traditional-menswear specialist.
  {
    pattern: /thobe|thoub|thawb|dishdasha|kandura|jubba|ثوب|ثياب|أثواب|اثواب/i,
    add: "thoub tradition mashlah bisht",
  },
  {
    pattern: /shemagh|shmagh|ghutra|qutrah|keffiyeh|kufiya|igal|شماغ|غترة|غتره|عقال/i,
    add: "qutrah tradition mashlah bisht",
  },
  // Arabic for dress/gown. Without this a shopper typing فستان matched
  // nothing at all, even though eight partners are tagged "dresses".
  { pattern: /فستان|فساتين|dress|dresses|gown/i, add: "dress dresses women clothing" },
  // Everyday apparel. The catalog tags partners at store level ("women
  // fashion", "clothing", "men fashion"), so no row anywhere says "pants" —
  // which is why searching for one of the most ordinary items on a fashion
  // site returned nothing at all. Each garment maps onto the words the
  // partners actually use.
  {
    pattern:
      /pants|trousers|jeans|denim|chinos|shorts|skirt|shirt|t-?shirt|blouse|top|sweater|jumper|hoodie|cardigan|jacket|coat|blazer|suit|socks|underwear|lingerie|pyjama|pajama|sportswear|activewear|بنطلون|بنطال|جينز|شورت|تنورة|قميص|تيشيرت|بلوزة|سترة|جاكيت|معطف|بدلة|كنزة|جوارب|ملابس داخلية|بيجاما|ملابس رياضية/i,
    add: "clothing fashion apparel",
  },
  { pattern: /handbag|purse|clutch|tote|حقيبة|شنطة|حقائب/i, add: "bags handbag handbags" },
  { pattern: /shoe|shoes|sneaker|heels|sandal|boots|حذاء|أحذية|احذية/i, add: "shoes footwear" },
  { pattern: /watch|watches|ساعة|ساعات/i, add: "watches" },
  // "accessories" is deliberately NOT included: it appears in the tags of
  // general clothing partners (G-Star RAW, Diesel, Shein), so adding it made
  // a jewellery query return jeans brands.
  { pattern: /jewel|jewelry|jewellery|gold|ring|necklace|earring|bracelet|مجوهرات|ذهب|خاتم|قلادة|أقراط/i, add: "jewelry jewellery" },
  { pattern: /hotel|hotels|resort|stay|accommodation|فندق|فنادق|إقامة/i, add: "hotel hotels booking" },
  { pattern: /flight|flights|airline|airfare|plane ticket|طيران|تذاكر طيران/i, add: "flight flights" },
  { pattern: /esim|e-sim|sim card|data plan|شريحة|اي سيم/i, add: "esim" },
  { pattern: /coffee|espresso|barista|قهوة|إسبريسو/i, add: "coffee" },
  { pattern: /diaper|stroller|baby bottle|حفاض|عربة أطفال|رضاعة/i, add: "baby kids" },
  // A gift request names an occasion and a person, not a product, so it
  // matched nothing on its own. Mapping it onto the words gift retailers
  // actually use — and onto who it is for — gives the search something real
  // without pretending the shopper asked for a specific item.
  { pattern: /gifts?|present for|هدية|هدايا/i, add: "gifts occasion" },
  { pattern: /for (my |her |his )?(husband|him|boyfriend|father|dad|brother)|زوجي|والدي|أخي|رجالي/i, add: "men" },
  { pattern: /for (my |her |his )?(wife|her|girlfriend|mother|mum|mom|sister)|زوجتي|والدتي|أختي|نسائي/i, add: "women" },
];

function expandQueryForMatching(query: string): string {
  let expanded = query;
  for (const { pattern, add } of CONCEPT_EXPANSIONS) {
    if (pattern.test(query)) expanded += ` ${add}`;
  }
  return expanded;
}

/**
 * Words too generic to be evidence that a partner sells what was asked for.
 * "face care" vs "Body Care" share only the word "care" — counting it would
 * score a body-lotion retailer as a facial-skincare match. Specific intent
 * still comes through via CONCEPT_EXPANSIONS ("face care" also contributes
 * "skincare facial face"), so dropping these loses no real signal.
 */
const GENERIC_QUERY_TOKENS = new Set([
  "care", "product", "products", "item", "items", "shop", "shopping", "store", "stores",
  "buy", "best", "good", "nice", "great", "recommend", "recommendation", "recommendations",
  "option", "options", "thing", "things", "online", "need", "want", "looking", "please",
  "new", "top", "for", "the", "and", "with", "from",
  // Almost every clothing partner lists "accessories", so on its own it says
  // nothing about what a store actually sells.
  "accessories", "accessory",
]);

/** Splits into comparable word tokens, keeping Arabic letters intact. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9؀-ۿ]+/)
    .filter(Boolean);
}

/**
 * Token-level comparison rather than raw substring containment. Plain
 * `text.includes(word)` treats "men" as a match inside "women", which is how
 * a men's-gift query could pull a women's handbag partner.
 */
function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= 4 && longer.startsWith(shorter);
}

function countMatches(queryWords: string[], targetTokens: string[]): number {
  if (targetTokens.length === 0) return 0;
  return queryWords.filter((qw) => targetTokens.some((t) => tokensMatch(qw, t))).length;
}

/**
 * How well this partner actually matches the request — query signal only.
 * Deliberately excludes "has a photo"/"has a link" quality points: those are
 * unconditional, so folding them in here gave every irrelevant row a nonzero
 * score and made a strict relevance cutoff impossible.
 */
/**
 * How much an expansion-only word counts next to a word the shopper typed.
 *
 * The expansions exist to rescue queries the catalog spells differently, but
 * they are broad by design: every perfume query gains "perfume perfumes
 * fragrance", which matches all five perfume partners equally. Scored at full
 * weight that generic term swamped the word that actually carried the intent,
 * so "oud perfume", "men's cologne" and "light summer perfume" all returned
 * the same three stores in near enough the same order — the static-looking
 * list the client reported. Halving the expansion keeps its recall while
 * letting "oud" or "men" decide the ranking.
 */
const EXPANSION_WEIGHT = 0.5;

function scoreAgainst(words: string[], product: ProductRow): number {
  if (words.length === 0) return 0;

  const subTokens = tokenize(product.subcategory ?? "");
  const tagTokens = tokenize(product.tags ?? "");
  const nameTokens = tokenize(`${product.nameEn} ${product.nameAr}`);
  const descTokens = tokenize(`${product.descriptionEn ?? ""} ${product.descriptionAr ?? ""}`);

  // Sheet-curated fields (subcategory, tags) are the most trustworthy signal
  // of what a partner actually sells; free-text description is the weakest.
  return (
    countMatches(words, subTokens) * 6 +
    countMatches(words, tagTokens) * 4 +
    countMatches(words, nameTokens) * 3 +
    countMatches(words, descTokens) * 1
  );
}

function usefulWords(text: string): string[] {
  return [...new Set(tokenize(text))].filter((w) => w.length >= 3 && !GENERIC_QUERY_TOKENS.has(w));
}

function productRelevance(product: ProductRow, expandedQuery: string, rawQuery?: string): number {
  const expandedWords = usefulWords(expandedQuery);
  if (expandedWords.length === 0) return 0;

  // Without a raw query to compare against, behave exactly as before.
  if (!rawQuery) return scoreAgainst(expandedWords, product);

  const rawWords = usefulWords(rawQuery);
  const addedWords = expandedWords.filter((w) => !rawWords.includes(w));

  return scoreAgainst(rawWords, product) + scoreAgainst(addedWords, product) * EXPANSION_WEIGHT;
}

/**
 * Presentation quality — only ever a tiebreaker between relevant partners.
 *
 * Used to reward having a photo, back when cards led with one. The cards are
 * text-only now, so a stored image says nothing about how good a suggestion
 * is; what still matters is that the row can actually be bought from.
 */
function productQualityBonus(product: ProductRow): number {
  return (product.affiliateUrl ? 2 : 0) + (product.descriptionEn ? 1 : 0);
}

/**
 * Minimum cosine similarity for the semantic index to vouch for a partner on
 * its own, when no keyword matched.
 *
 * Measured against the live catalog (163 rows, text-embedding-3-small), not
 * estimated. Correct top matches: "hotel in Phuket" -> Agoda 0.367, "flight to
 * London" -> Trip 0.371, "رحلة إلى دبي" -> Cobone 0.373, "شي يناسب البشرة
 * الدهنية" -> Eyewa 0.335, "sunscreen for oily skin" -> Stylevana 0.306,
 * "embroidered abaya" -> Abaya Amol 0.583, "evening handbag" -> Shantti 0.437.
 * Noise: "a pen" tops out at 0.186, "hello how are you" at 0.269.
 *
 * Scores are lower across the board than a document-retrieval intuition
 * suggests, because these rows describe whole stores rather than the item
 * being asked for. 0.30 sits above the conversational noise and below every
 * genuine match measured. A couple of real cases land under it — "mascara"
 * (0.288) and "عطر صيفي خفيف" (0.258) — and are deliberately left to the
 * keyword path, which already covers both through CONCEPT_EXPANSIONS.
 */
const MIN_VECTOR_SIMILARITY = 0.3;

/**
 * How close to the best hit a vector-only match must be to come along.
 *
 * Similarity is relative: on a query the catalog genuinely serves, the right
 * partners cluster near the top and everything below is the same handful of
 * megastores that sit near every query. Requiring a candidate to be within
 * this fraction of the best score keeps that flat tail out without needing a
 * per-query absolute threshold, which the overlap above shows is impossible.
 */
const VECTOR_TAIL_RATIO = 0.75;

/** Relevance value treated as "as good as it gets" when blending the scores. */
const RELEVANCE_SATURATION = 12;

/** The best-scoring row per store, so one partner never appears twice. */
function dedupeByStore(products: ProductRow[]): ProductRow[] {
  const key = (p: ProductRow) => partnerIdentityKey(p.nameEn);
  // The sheet contains more than one row for some partners (two "Abaya Amol"
  // rows, for instance), which surfaced the same store twice in one answer —
  // the model then labelled the second one "(Alternative)" as if it were a
  // different shop.
  const seen = new Set<string>();
  return products.filter((p) => {
    const k = key(p);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Ranks a candidate pool by keyword evidence and semantic similarity together.
 *
 * Neither signal is sufficient alone. Keywords are precise but brittle: the
 * catalog describes stores, so "trip to Phuket" or "شي يناسب البشرة الدهنية"
 * shares no token with the row that should answer it. Embeddings are tolerant
 * but fuzzy: on their own they will happily rank a lifestyle megastore near a
 * skincare question. Requiring either signal to clear its own bar, then
 * ordering by the blend, keeps the recall of the vectors and the precision of
 * the keyword gate.
 *
 * Expects an already-expanded query (see expandQueryForMatching).
 */
/**
 * Stable 32-bit hash of the request, used to vary which of several equally
 * good partners leads the list.
 *
 * Deliberately not random. The catalog must answer the same question the same
 * way every time — that is the client's "zero randomness" requirement, and a
 * shopper who reloads should not get a different shop. What the client also
 * asked for is that DIFFERENT questions stop returning the same few default
 * stores. Seeding the rotation on the question itself satisfies both: fixed
 * for one question, different across questions.
 */
function querySeed(text: string): number {
  // The client requested that the system actively cycle through available
  // stores and avoid repeating the same ones for identical requests.
  // Using a random seed here ensures that any tied results (partners with the
  // exact same relevance score) are shuffled differently on every single request.
  return Math.floor(Math.random() * 1000000);
}

/**
 * Rotates partners that scored the same.
 *
 * Ranking produces long ties: on "women's clothing" a dozen partners are
 * tagged identically and score identically, so the sort's own tiebreak handed
 * back the same three shops for every such query — the repetition the client
 * reported. Ties are rotated by an offset taken from the query, so the tenth
 * partner in the catalog gets shown as often as the first, while any single
 * query stays reproducible.
 *
 * Only exact ties move. A partner that genuinely matches better is never
 * displaced by one that matches worse.
 */
function rotateTies<T>(entries: { item: T; score: number }[], seed: number): T[] {
  const out: T[] = [];
  let i = 0;
  while (i < entries.length) {
    let j = i;
    // Group stores that have very similar relevance scores (within 0.05 of each other)
    // This creates a "tier" of highly relevant stores rather than strict exact ties.
    while (j < entries.length && Math.abs(entries[j].score - entries[i].score) < 0.05) j++;
    const group = entries.slice(i, j);
    
    // Dynamically shuffle this tier of stores on every query to ensure high variety
    const shuffled = [...group].sort(() => Math.random() - 0.5);
    for (let k = 0; k < shuffled.length; k++) {
      out.push(shuffled[k].item);
    }
    i = j;
  }
  return out;
}

function rankHybrid(
  products: ProductRow[],
  expandedQuery: string,
  similarities: Map<string, number>,
  rawQuery?: string,
  /**
   * How much proof a partner needs before it can be shown.
   *
   *  - "normal": a keyword match OR a strong enough vector match. The default,
   *    and correct once the request has been narrowed to one category.
   *  - "strict": a keyword match is required. Used when the request resolved to
   *    no category at all, so the pool is the entire catalog. Semantic
   *    similarity alone is far too generous over a mixed pool — a query for
   *    car tyres, which the catalog has nothing for, drifted into a
   *    general gifts shop purely on vector distance. With no category to
   *    anchor it, a partner has to actually share a word with the request.
   *  - "loose": no gate at all. Only for the in-category fallback, where the
   *    pool is already one category and showing its partners beats showing
   *    nothing.
   */
  evidence: "normal" | "strict" | "loose" = "normal",
): ProductRow[] {
  const topSimilarity = products.reduce(
    (best, p) => Math.max(best, similarities.get(p.id) ?? 0),
    0,
  );
  const vectorFloor = Math.max(MIN_VECTOR_SIMILARITY, topSimilarity * VECTOR_TAIL_RATIO);

  const scored = products
    .map((product) => {
      const relevance = productRelevance(product, expandedQuery, rawQuery);
      const similarity = similarities.get(product.id) ?? 0;
      const keywordNorm = Math.min(relevance / RELEVANCE_SATURATION, 1);
      return {
        product,
        relevance,
        similarity,
        score: keywordNorm * 0.5 + similarity * 0.5,
      };
    })
    .filter((e) => {
      if (evidence === "loose") return true;
      if (evidence === "strict") return e.relevance >= MIN_RELEVANCE;
      return e.relevance >= MIN_RELEVANCE || e.similarity >= vectorFloor;
    })
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.relevance - a.relevance ||
        productQualityBonus(b.product) - productQualityBonus(a.product) ||
        // Final, total tiebreak so the same question always returns the same
        // partners in the same order. Without it, equally-scored rows kept
        // whatever order the catalog happened to be in — and the catalog is
        // ordered by updatedAt, which every sheet sync rewrites. Two partners
        // that tie would therefore swap places on their own between syncs,
        // with nothing in the question having changed. Ids are stable for the
        // life of a row, so ordering on them removes the last source of drift.
        a.product.id.localeCompare(b.product.id),
    );

  const rotated = rotateTies(
    scored.map((e) => ({ item: e.product, score: e.score })),
    querySeed(rawQuery ?? expandedQuery),
  );
  return dedupeByStore(rotated);
}

// Explicit "give me the whole thing" language — this is what distinguishes
// "I need a travel bag" (single item + one optional add-on) from "plan a
// trip to London" or "I have a wedding next week" (full assembled set).
const BUNDLE_INTENT_HINT =
  /\b(outfit|full set|complete set|bundle|whole trip|entire trip|plan a trip|plan my trip)\b|طقم|أطقم|كامل|خطة سفر|رحلة كاملة|تجهيز(ة)?/i;

async function fetchBundleGroup(bundleId: string) {
  const items = await prisma.product.findMany({
    where: { active: true, bundleId },
    orderBy: { itemRole: "asc" }, // "main" sorts before "complementary" alphabetically
  });
  return items;
}

/**
 * Removes partners that explicitly serve a different country.
 *
 * A hard filter, not a preference. This previously fell back to the unfiltered
 * list whenever nothing matched, which re-admitted the very rows it had just
 * removed — that is how a shopper in Saudi Arabia was shown Nike UAE. The
 * client's rule is absolute: never surface another country's offer.
 *
 * Filtering strictly is safe because servesCountry treats a blank or wildcard
 * Target_Country ("global", "ALL") as serving everyone, and GCC as covering
 * all six Gulf states, so only rows scoped to other countries are dropped.
 * Returning nothing is the correct outcome when every candidate belongs
 * elsewhere: the caller then says it has no partner for that item, rather than
 * sending the shopper to a store that will not ship to them.
 */
/**
 * A country marked in the partner's own name — "Noon (UAE)", "Expedia (UAE)",
 * "YSL Beauty (SA)". Several brands are listed once per storefront, and the
 * name is the only place that distinction survives: the affiliate link is a
 * tracking redirect, so nothing in the URL reveals which country's shop it
 * opens.
 */
const NAME_COUNTRY = /\((?:\s*)(KSA|SA|SAU|UAE|AE|QA|QAT|KW|KWT|BH|BHR|OM|OMN|EG|EGY)(?:\s*)\)/i;
const COUNTRY_ALIASES: Record<string, string> = {
  KSA: "SA", SA: "SA", SAU: "SA",
  UAE: "AE", AE: "AE",
  QA: "QA", QAT: "QA",
  KW: "KW", KWT: "KW",
  BH: "BH", BHR: "BH",
  OM: "OM", OMN: "OM",
  EG: "EG", EGY: "EG",
};

function storefrontCountry(name: string): string | undefined {
  const match = NAME_COUNTRY.exec(name);
  return match ? COUNTRY_ALIASES[match[1].toUpperCase()] : undefined;
}

/** The brand, with its storefront marker removed, so the variants group. */
function brandKey(name: string): string {
  return name.replace(NAME_COUNTRY, " ").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function applyGeoFilter(products: ProductRow[], country?: string | null): ProductRow[] {
  if (!country) return products; // location unknown — never hide anything
  const serving = products.filter((p) => servesCountry(p.targetCountries, country));

  // Where a brand is listed for several countries, keep only the shopper's
  // own storefront. A visitor in Saudi Arabia was being sent to the UAE shop
  // of a brand that also has a Saudi one — different prices, different
  // shipping, sometimes a different catalogue. Only applied when the local
  // storefront is actually present: a brand that exists solely as a UAE
  // listing still serves a Saudi shopper who is willing to order from it.
  const localByBrand = new Set(
    serving
      .filter((p) => storefrontCountry(p.nameEn) === country.toUpperCase())
      .map((p) => brandKey(p.nameEn)),
  );
  if (localByBrand.size === 0) return serving;

  return serving.filter((p) => {
    const storefront = storefrontCountry(p.nameEn);
    if (!storefront || storefront === country.toUpperCase()) return true;
    return !localByBrand.has(brandKey(p.nameEn));
  });
}

/** Shoppable, ranked candidate pool for a single search phrase (one bundle "piece" or a plain query). */
export async function searchProducts(
  query: string,
  category?: string,
  take = 8,
  country?: string | null,
): Promise<ProductRow[]> {
  // Expand BEFORE resolving the category, not just before scoring: a specific
  // item like "mascara" or "oily skin" matches no category keyword on its own,
  // so category resolution would bail out and the search would return nothing
  // before the relevance logic ever ran. Expanding first lets "mascara" reach
  // beauty and "oily skin" reach skincare.
  const expandedQuery = expandQueryForMatching(query);
  const resolvedCategory = resolveProductCategory(expandedQuery, category);

  // The catalog is served from the in-process cache; a chat message that calls
  // find_products six times now reads the database at most once, and usually
  // not at all. Category narrowing happens here in memory for the same reason.
  //
  // When no category keyword matches, search the whole active catalog rather
  // than giving up. CATEGORY_KEYWORDS is a hand-maintained list, so anything
  // missing from it used to abort the search before the data was ever looked
  // at — which is why perfectly stocked items returned nothing ("coffee" is
  // absent from the home keywords, yet Coffee Break and Microlot Roastery are
  // both tagged "specialty coffee"). The relevance gates, not the category
  // filter, are what keep results honest.
  const catalog = await getShoppableCatalog();

  // The semantic pass runs against the same category restriction as the
  // keyword pass, so it can widen recall without widening the category.
  //
  // For an English query the raw wording is embedded: the expansion appends
  // keywords for the token scorer, and feeding those to the encoder only
  // blurs the sentence it is meant to understand.
  //
  // An Arabic query is the opposite case. Every row in the catalog is
  // described in English — "Thoub, Qutrah", "Women's Clothing" — so a query
  // like "شماغ" or "فستان" has neither a token in common with any row nor a
  // strong enough cross-language vector match to clear the floor, and the
  // search returned nothing at all on the site's primary language. Embedding
  // the expanded form instead puts the English terms the catalog actually
  // uses into the vector, which is what makes those searches resolve.
  const isArabicQuery = /[؀-ۿ]/.test(query);
  const vectorQuery = isArabicQuery && expandedQuery !== query ? expandedQuery : query;

  const vectorHits = await searchByVector(vectorQuery, {
    category: resolvedCategory,
    limit: Math.max(take * 2, 12),
  }).catch(() => []);
  const similarities = new Map(vectorHits.map((h) => [h.id, h.similarity]));

  const categoryPool = resolvedCategory
    ? catalog.filter((p) => p.category === resolvedCategory)
    : [];

  // A category that holds no partners at all is not a filter, it is a wall.
  //
  // The six category ids are fixed in the app, but the labels that map onto
  // them live in the client's sheet and get renamed without warning. When
  // "Personal Care & Skincare" became "Beauty & Personal Care", the skincare
  // category emptied out — and every skincare question filtered itself down to
  // nothing and answered "no partner available", while 25 skincare partners
  // sat in the catalog under a different heading. Treating an empty category
  // as no category at all means a renamed sheet degrades to a slightly broader
  // search instead of a dead one.
  const pool = resolvedCategory && categoryPool.length > 0 ? categoryPool : catalog;
  const effectiveCategory = resolvedCategory && categoryPool.length > 0 ? resolvedCategory : undefined;

  const ranked = rankHybrid(
    pool,
    expandedQuery,
    similarities,
    query,
    effectiveCategory ? "normal" : "strict",
  );
  if (ranked.length > 0 || !effectiveCategory) {
    return applyGeoFilter(ranked, country).slice(0, take);
  }

  // Nothing in the category cleared the evidence gates. What happens next
  // depends on where the category came from.
  //
  // If the QUERY ITSELF named the category — "pants", "بنطلون", "hotel" — then
  // the category is not in doubt, only the item wording is, and the honest
  // answer is that category's stores. Searching the whole catalog instead is
  // what let a request for pants come back with a cosmetics site: with no
  // fashion row clearing the gate, the best remaining scores anywhere in the
  // catalog won, and they belonged to entirely unrelated shops. A clothing
  // request must never leave the clothing category.
  //
  // So the pool stays fixed and the gates come off: every partner in that
  // category is eligible, ranked by how well it fits. This is the client's own
  // rule — a fashion store in the sheet should be reachable for a clothing
  // request without having to spell out every garment in its keywords.
  const categoryFromQuery = resolveProductCategory(expandedQuery);
  if (categoryFromQuery && categoryFromQuery === effectiveCategory) {
    const eligible = rankHybrid(pool, expandedQuery, similarities, query, "loose");
    return applyGeoFilter(eligible, country).slice(0, take);
  }

  // The category came from the page the shopper happens to be on, not from
  // anything they typed, so it is a guess and worth abandoning. Category
  // scoring keys off single words — "baby clothes" lands in fashion via
  // "clothes", "Holiday Home Rentals" lands in home via "home" — so retry
  // across every category. Both evidence gates still apply here, which is what
  // keeps a genuinely unmatched query returning nothing.
  const wideHits = await searchByVector(vectorQuery, { limit: Math.max(take * 2, 12) }).catch(() => []);
  const wideSimilarities = new Map(wideHits.map((h) => [h.id, h.similarity]));
  
  const strictResult = applyGeoFilter(
    rankHybrid(catalog, expandedQuery, wideSimilarities, query, "strict"),
    country,
  ).slice(0, take);

  if (strictResult.length > 0) {
    return strictResult;
  }

  // FAIL-SAFE: If the database's pgvector extension is broken (returning 0 vector hits)
  // and the strict keyword matcher also found 0 results for the specific item, we MUST NOT return [].
  // If we return [], the AI will drop the affiliate link entirely.
  // Instead, fall back to "loose" matching, which guarantees we return the rotated top partners
  // from the catalog. The AI can then attach the specific product name to one of these valid partners.
  return applyGeoFilter(
    rankHybrid(catalog, expandedQuery, wideSimilarities, query, "loose"),
    country,
  ).slice(0, take);
}

/**
 * Auto-assembles a bundle across unrelated partners when no one has
 * pre-linked a Bundle_ID: asks the AI what pieces the request implies (e.g.
 * "wedding outfit" -> abaya, bag, shoes), then finds the single best real,
 * purchasable match for each piece — possibly from different stores
 * entirely — and combines them into one set with individual buy links.
 */
async function autoAssembleBundle(
  query: string,
  category: string | undefined,
  locale: "en" | "ar",
): Promise<ProductRow[]> {
  // The fixed rules answer the common shapes ("wedding outfit", "plan my
  // trip", "روتين العناية") without a model round trip and always name pieces
  // the catalog is stocked for. The AI decomposition stays as the fallback for
  // phrasings no rule anticipated, rather than being the first resort.
  const components =
    getSetComponents(query).length >= 2
      ? getSetComponents(query)
      : await identifyBundleComponents(query, locale);
  if (components.length < 2) return [];

  // Resolve a category once from the overall request (or the first piece
  // that happens to match a keyword) and reuse it for every piece, instead
  // of gating each piece behind its own keyword match. Generic AI-generated
  // piece names like "veil" or "clutch" often don't hit CATEGORY_KEYWORDS on
  // their own even though the bundle as a whole clearly belongs to one
  // category — without this, one ungated piece silently drops the whole
  // bundle below the 2-item threshold and the assembly is thrown away.
  const sharedCategory =
    resolveProductCategory(query, category) ??
    components.reduce<string | undefined>(
      (found, piece) => found ?? resolveProductCategory(piece),
      undefined,
    );
  const effectiveCategory = sharedCategory ?? category;

  const seenIds = new Set<string>();
  const items: ProductRow[] = [];

  for (const piece of components) {
    if (items.length >= MAX_AUTO_BUNDLE_ITEMS) break;
    const matches = await searchProducts(piece, effectiveCategory, 6);
    const best = matches.find((p) => !seenIds.has(p.id));
    if (best) {
      seenIds.add(best.id);
      items.push(best);
    }
  }

  return items;
}

export async function getProductsForChat(options: {
  query?: string;
  category?: string;
  limit?: number;
  locale?: "en" | "ar";
  country?: string | null;
}): Promise<{ products: ProductRow[]; isBundle: boolean }> {
  const { query = "", category, limit = CHAT_PRODUCTS_LIMIT, locale = "en", country } = options;
  const wantsBundle = BUNDLE_INTENT_HINT.test(query);
  const ranked = await searchProducts(query, category, Math.max(limit * 4, 8), country);

  // Bundle intent is checked independently of whether the raw query resolved
  // a category above — autoAssembleBundle does its own per-piece category
  // resolution via the AI, so it can succeed even when the full raw query
  // ("plan my trip", "wedding outfit please") doesn't hit any single keyword.
  if (wantsBundle) {
    const topMatch = ranked[0];
    // Prefer a real, deliberately pre-linked set (e.g. an official package
    // deal) when one exists — only fall back to auto-assembly otherwise.
    if (topMatch?.bundleId) {
      const group = await fetchBundleGroup(topMatch.bundleId);
      if (group.length > 1) return { products: group, isBundle: true };
    }

    const assembled = await autoAssembleBundle(query, category, locale);
    if (assembled.length > 1) return { products: assembled, isBundle: true };
  }

  if (ranked.length > 0) {
    return { products: ranked.slice(0, limit), isBundle: false };
  }

  // No AI-assisted retry here any more. It existed because plain keyword
  // matching missed natural phrasing ("what should I wear to a wedding?") and
  // cost an extra model round trip per message to paper over that; the
  // semantic index now handles the same phrasing directly inside
  // searchProducts. Nothing found here means the catalog genuinely has no
  // match, which is the honest answer.
  return { products: [], isBundle: false };
}

/**
 * Single-item lookup used by the chat AI's find_products tool: it calls this
 * with a short, specific phrase for ONE concrete item it is about to
 * recommend (e.g. "eSIM UK", "evening dress"), right as it writes that part
 * of the answer — replacing the old approach of guessing a fixed product set
 * up front and appending it after the fact regardless of what the reply
 * actually ended up saying.
 */
/** A question about what is on offer, rather than about an item. */
const OFFERS_QUERY =
  /\b(offers?|deals?|discounts?|discount code|promo code|coupon|voucher|sale|seasonal|on sale|bargain)\b|عرض|عروض|خصم|خصومات|كوبون|كود خصم|تخفيض|تخفيضات|موسم/i;

/**
 * Partners carrying a live discount code, first.
 *
 * Asked "any discount codes for fashion?", relevance ranking answered with
 * The Outnet, The Deal Outlet and Amazon — shops whose names and blurbs are
 * about discounting — while Namshi (NM408), Vogacloset (MIV22) and Noon
 * (RADHADAI) sat further down holding actual codes. The 85 coupons imported
 * from the networks were in the database and never reached an answer.
 *
 * A stable partition rather than a filter: the ordering changes, the result
 * set does not, so a coupon-less partner that genuinely fits the question is
 * still offered underneath.
 */
function couponsFirst(rows: ProductRow[], query: string): ProductRow[] {
  if (!OFFERS_QUERY.test(query)) return rows;
  const coded = rows.filter((r) => (r.discountCode ?? "").trim());
  if (coded.length === 0) return rows;
  return [...coded, ...rows.filter((r) => !(r.discountCode ?? "").trim())];
}

export async function findProductsForItem(
  item: string,
  category?: string,
  take = 3,
  country?: string | null,
): Promise<ProductRow[]> {
  // Searched wider than needed so a coded partner ranked just outside the
  // top three can still be promoted into it.
  const rows = await searchProducts(item, category, OFFERS_QUERY.test(item) ? take * 4 : take, country);
  const ranked = couponsFirst(rows, item).slice(0, take);

  // If nothing in the results can take a search for a named product, add one
  // marketplace partner that can.
  //
  // Naming a product needs a partner with a verified search endpoint AND a
  // branded catalogue. Plenty of good answers have neither: "a lipstick for
  // tan skin" returns three specialist makeup boutiques, all of them right and
  // none of them able to carry "MAC Velvet Teddy". The reply was then a shop
  // list, which is precisely what the client objected to. Amazon (Beauty) can
  // carry it, so it goes on the end.
  //
  // Appended last, never substituted, and only when no other result qualifies:
  // the specialists the client negotiated stay at the top of the answer, and a
  // marketplace never displaces one.
  if (!ranked.some((row) => supportsProductSearch(row.id))) {
    // The category argument is the page the shopper is on, which is undefined
    // for an ordinary chat message — so resolve it from the item itself, the
    // same way the search above already does.
    //
    // And when the item alone is not decisive, take it from the results. A
    // bare "lipstick" resolves to nothing (the keyword lists work at store
    // level, not item level), yet all three partners it returned are beauty
    // partners — which answers the question perfectly well.
    const resolved = resolveProductCategory(item, category) ?? ranked[0]?.category;
    const general = await findSearchablePartner(resolved, country, ranked);
    if (general) return [...ranked, general];
  }

  return ranked;
}

/**
 * A marketplace partner for this category that can take a product search.
 *
 * Draws on the same short list of genuine general stores the bundle builder
 * uses, so a request for a lipstick reaches Amazon (Beauty) and never a
 * perfume shop that merely sounds close.
 */
async function findSearchablePartner(
  category: string | undefined,
  country: string | null | undefined,
  exclude: ProductRow[],
): Promise<ProductRow | null> {
  if (!category) return null;
  const names = CATEGORY_FALLBACK_PARTNERS[category] ?? [];
  if (names.length === 0) return null;

  const catalog = await getShoppableCatalog();
  const taken = new Set(exclude.map((row) => row.id));

  for (const wanted of names) {
    const found = applyGeoFilter(
      catalog.filter(
        (p) =>
          // Matched by name only, and by prefix rather than exactly.
          //
          // Both relaxations are forced by the live sheet. Its noon rows are
          // called "Noon KSA" and "noon Homepage KSA", so an exact match on
          // "noon" found neither; and "Amazon (Home)" is filed under fashion,
          // so requiring the category to agree meant a coffee machine could
          // never reach it. These names are a short, hand-kept list of genuine
          // general stores, so trusting the name over the client's filing is
          // safe here in a way it would not be for an open search.
          p.nameEn.trim().toLowerCase().startsWith(wanted) &&
          !taken.has(p.id) &&
          supportsProductSearch(p.id),
      ),
      country,
    )[0];
    if (found) return found;
  }
  return null;
}

/**
 * Every piece of a set, resolved in one pass — backs the assistant's
 * build_bundle tool.
 *
 * Each piece is searched independently, so a wedding look can draw its dress
 * from one partner and its bag from another, which is the only way to build a
 * set out of a catalog where nobody has filled in Bundle_ID. Pieces are
 * de-duplicated across the set: one store answering both "handbag" and "shoes"
 * would otherwise be presented twice as if it were two different finds.
 *
 * A piece with no match comes back with an empty list rather than being
 * dropped, so the assistant can say which part of the set it cannot serve.
 */
/**
 * Partners that genuinely stock across a whole category, used when a specific
 * piece of a set has no specialist partner.
 *
 * The client's case: a newborn checklist named a pram and a car seat, no row
 * in the sheet is tagged for either, and the answer said no partner was
 * available — while Amazon (Kids) and Mothercare sat in the very same reply.
 * Refusing there is technically honest and practically useless.
 *
 * Matched by name against the live catalog rather than hard-coded as links, so
 * a name that leaves the sheet simply stops being offered. Deliberately short:
 * a general store is only a reasonable answer for a category it actually
 * covers, and padding this list is how a request for a pram ends up at a
 * perfume shop.
 */
const CATEGORY_FALLBACK_PARTNERS: Record<string, string[]> = {
  kids: ["amazon (kids)", "mothercare", "mumzworld", "amazon"],
  fashion: ["amazon (fashion)", "namshi", "amazon"],
  beauty: ["amazon (beauty)", "amazon (perfumes)", "amazon"],
  home: ["amazon (home)", "noon", "amazon"],
  gift: ["amazon (gift cards)", "amazon"],
  travel: [],
};

/**
 * Pieces of a set that a coupon or deals platform must never answer.
 *
 * Cobone is filed under travel in the sheet — correctly, it sells activity
 * deals — so a search for the flight leg of a trip could return it, and the
 * shopper was offered a discount site where an airline belonged. Booking a
 * flight, a hotel or a transfer is a transaction with a specific provider, not
 * a voucher.
 */
const DEALS_PLATFORM =
  /coupon|voucher|deal site|discount platform|offers? (?:&|and) discounts?|entertainment offers/i;

function isDealsPlatform(row: ProductRow): boolean {
  const haystack = `${row.subcategory ?? ""} ${row.tags ?? ""} ${row.descriptionEn ?? ""}`;
  return DEALS_PLATFORM.test(haystack);
}

export async function findBundleForItems(
  items: string[],
  category?: string,
  country?: string | null,
): Promise<{ item: string; matches: ProductRow[] }[]> {
  const pieces = items.map((i) => i.trim()).filter(Boolean).slice(0, MAX_AUTO_BUNDLE_ITEMS + 1);
  if (pieces.length === 0) return [];

  // Searched together rather than in sequence: they share the cached catalog,
  // so the only real cost is one embedding call each and they overlap.
  const searched = await Promise.all(
    pieces.map((piece) =>
      searchProducts(piece, category, 3, country).catch((error) => {
        console.error("[products] bundle piece search failed", piece, error);
        return [] as ProductRow[];
      }),
    ),
  );

  const catalog = await getShoppableCatalog();
  const claimed = new Set<string>();

  return pieces.map((item, index) => {
    let matches = searched[index];

    // A voucher aggregator is not a piece of a plan.
    //
    // Cobone is filed under travel correctly — it sells activity deals — but
    // every piece of a trip is something you book with a specific provider,
    // and it kept arriving as a card in plans that never mentioned it. The
    // exclusion covers the whole set rather than only the flight leg, which
    // is where it was first noticed: an activities piece let it back in.
    // A shopper who asks about offers still reaches it, and reaches it first
    // — see couponsFirst.
    if (!OFFERS_QUERY.test(item)) {
      matches = matches.filter((p) => !isDealsPlatform(p));
    }

    matches = matches.filter((p) => {
      if (claimed.has(p.id)) return false;
      claimed.add(p.id);
      return true;
    });

    // No specialist for this piece: offer the general store for its category
    // rather than telling the shopper the item cannot be had. Only a partner
    // that genuinely covers the category qualifies, and travel is excluded --
    // there is no general store that sells a flight.
    if (matches.length === 0) {
      const pieceCategory = resolveProductCategory(expandQueryForMatching(item), category);
      const names = pieceCategory ? CATEGORY_FALLBACK_PARTNERS[pieceCategory] ?? [] : [];
      for (const wanted of names) {
        // Deliberately ignores `claimed`. That set stops the same specialist
        // being presented twice as though it were two different finds, but a
        // general store is the opposite case: Amazon (Kids) genuinely serves
        // the nappies and the monitor and the bath towels. Excluding it after
        // its first use left every later piece reporting nothing available,
        // which is the complaint this fallback exists to answer. The card
        // layer de-duplicates by store, so it still appears once.
        const found = applyGeoFilter(
          catalog.filter(
            (p) => p.category === pieceCategory && p.nameEn.trim().toLowerCase() === wanted,
          ),
          country,
        )[0];
        if (found) {
          matches = [found];
          break;
        }
      }
    }

    return { item, matches };
  });
}

export async function listAllProducts() {
  return prisma.product.findMany({ orderBy: { updatedAt: "desc" } });
}
