/**
 * Reads a spending limit out of the shopper's own words and splits it across
 * the pieces of a basket.
 *
 * The brief asks for baskets that match the shopper's exact budget from the
 * first message. Two halves of that are separable, and only one of them is
 * blocked on data:
 *
 *  - Understanding the budget and dividing it sensibly across the pieces of a
 *    look, a routine or a trip is pure logic and works today.
 *  - Filtering to items that actually cost that much needs unit prices, which
 *    the sheet does not carry (Price is blank on every row) and which arrive
 *    with the affiliate product feeds.
 *
 * So this module produces the allocation and hands it to the assistant as a
 * per-piece target to shop against. When feed prices land, the same allocation
 * becomes the filter without the parsing or the split changing.
 */

export type Budget = {
  /** Total the shopper said they want to spend, in `currency`. */
  amount: number;
  /** ISO-ish code as written by the shopper, or inferred from their country. */
  currency: string;
  /** True when they said "under"/"up to" rather than naming a target. */
  isCeiling: boolean;
};

export type BudgetSlice = {
  piece: string;
  amount: number;
  currency: string;
  /**
   * True when `amount` is a price we actually looked up (a live fare) rather
   * than a share of the budget. The two must never be presented the same way:
   * one is what the flight costs, the other is what is left to spend on the
   * dress.
   */
  isRealPrice?: boolean;
};

export type BudgetPlan = {
  total: number;
  currency: string;
  isCeiling: boolean;
  slices: BudgetSlice[];
  /** Sum of the real prices taken off the top before the split. */
  committed: number;
  /** True when the real prices alone already exceed the stated budget. */
  overBudget: boolean;
};

/** A price we know for certain, because it came from a live lookup. */
export type KnownPrice = { piece: string; amount: number; currency: string };

/** Gulf currencies plus the two the catalog's global partners price in. */
const CURRENCY_WORDS: { pattern: RegExp; code: string }[] = [
  { pattern: /\bsar\b|\bsr\b|ريال\s*سعودي|ريال|﷼/i, code: "SAR" },
  { pattern: /\baed\b|\bdhs?\b|درهم|دراهم/i, code: "AED" },
  { pattern: /\bkwd\b|دينار\s*كويتي|دينار/i, code: "KWD" },
  { pattern: /\bqar\b|ريال\s*قطري/i, code: "QAR" },
  { pattern: /\bbhd\b|دينار\s*بحريني/i, code: "BHD" },
  { pattern: /\bomr\b|ريال\s*عماني/i, code: "OMR" },
  { pattern: /\busd\b|\$|دولار/i, code: "USD" },
  { pattern: /\beur\b|€|يورو/i, code: "EUR" },
];

/** What a shopper in each country means when they just say "500". */
const COUNTRY_CURRENCY: Record<string, string> = {
  SA: "SAR",
  AE: "AED",
  KW: "KWD",
  QA: "QAR",
  BH: "BHD",
  OM: "OMR",
};

/**
 * Arabic-Indic digits are what an Arabic keyboard produces by default, so a
 * budget typed as "ميزانية ١٥٠٠" has to normalise before any number can be
 * read out of it.
 */
function normalizeDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
}

/**
 * Words that mark the number as a limit rather than any other quantity in the
 * sentence. Without one of these, a number is far more likely to be a size, a
 * quantity, a year or a room count than a budget — "3 nights in Dubai" and
 * "size 40 shoes" both carry numbers that must not become a spending limit.
 */
const BUDGET_CUE =
  /\b(budget|spend|spending|under|below|less than|up to|max|maximum|around|about|within|no more than|cheaper than)\b|ميزاني|أقل من|اقل من|حدود|في\s*حدود|بحدود|ما\s*يزيد|لا\s*يزيد|حتى|تحت|بحوالي|حوالي|قرابة|بمبلغ|مبلغ/i;

/** Phrasings that mean "this is the most I'll pay", as opposed to a target. */
const CEILING_CUE =
  /\b(under|below|less than|up to|max|maximum|no more than|cheaper than|within)\b|أقل من|اقل من|لا\s*يزيد|ما\s*يزيد|حتى|تحت|في\s*حدود|بحدود|حدود/i;

/**
 * A number with a currency attached to it — "12,000 SAR", "﷼٥٠٠٠", "$300".
 *
 * This is its own budget cue. Requiring a word like "budget" or "under" is
 * right for a bare number, where the alternatives (a size, a year, a room
 * count, three nights) are far more likely than a spending limit. But nobody
 * writes a shoe size in riyals. "12,000 SAR for Dubai — flights, a hotel and
 * an outfit" states a lump sum as plainly as a sentence can, and it was
 * previously read as no budget at all, which is precisely the phrasing the
 * budget finder exists to serve.
 */
const CURRENCY_ALTERNATION = CURRENCY_WORDS.map((c) => c.pattern.source).join("|");
const AMOUNT_WITH_CURRENCY = new RegExp(
  `(\\d[\\d,.\\s]*)\\s*(k\\b|ألف|الف)?\\s*(?:${CURRENCY_ALTERNATION})` +
    `|(?:${CURRENCY_ALTERNATION})\\s*(\\d[\\d,.\\s]*)\\s*(k\\b|ألف|الف)?`,
  "i",
);

/**
 * Pulls the spending limit out of a message.
 *
 * Returns null unless the message actually signals a budget — silence is the
 * right answer far more often than a guess, because inventing a limit the
 * shopper never set would narrow their basket for no reason.
 */
export function parseBudget(query: string, country?: string | null): Budget | null {
  if (!query) return null;
  const text = normalizeDigits(query);

  // Thousands separators are normal in these amounts ("1,500 SAR"), and a
  // trailing k is common in chat ("around 2k").
  const cued = BUDGET_CUE.test(text);
  const match = cued
    ? text.match(/(\d[\d,.\s]*)\s*(k\b|ألف|الف)?/i)
    : text.match(AMOUNT_WITH_CURRENCY);
  if (!match) return null;

  // The currency-first branch of AMOUNT_WITH_CURRENCY fills the later groups.
  const digits = (match[1] ?? match[3] ?? "").replace(/[,\s]/g, "");
  if (!digits) return null;
  const thousands = match[1] ? match[2] : match[4];

  let amount = Number.parseFloat(digits);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (thousands) amount *= 1000;

  // A "budget" of 3 is a typo or a misread quantity, and one of 10 million is
  // not a shopping basket. Both would produce nonsense allocations.
  if (amount < 20 || amount > 1_000_000) return null;

  const explicit = CURRENCY_WORDS.find((c) => c.pattern.test(text));
  const currency =
    explicit?.code ?? (country ? COUNTRY_CURRENCY[country.toUpperCase()] : undefined) ?? "SAR";

  return { amount, currency, isCeiling: CEILING_CUE.test(text) };
}

/**
 * What each kind of piece typically costs, as a range in SAR.
 *
 * These replace the abstract weights the split used to run on. A weight of 5
 * for a flight and 1 for an eSIM says the flight is five times the eSIM, which
 * is not true in any direction a shopper would recognise — a Gulf fare is
 * nearer forty times an eSIM. Splitting on real ranges puts the allowance
 * somewhere a person would actually spend it, and the same ranges answer the
 * client's request for an estimate when no source carries a real price.
 *
 * They are TYPICAL RANGES FOR A KIND OF ITEM, and must always be presented as
 * such. They are emphatically not a price for a named partner: nothing here
 * knows what a specific shop charges, and stating a range as if it were that
 * shop's price is the same failure as the invented flight fares.
 */
const PIECE_PROFILES: { pattern: RegExp; typical: [number, number] }[] = [
  // Trip anchors — one fare or a week's rooms dwarfs everything else.
  { pattern: /flight|airfare|plane|ticket to|طيران|تذكرة|تذاكر/i, typical: [700, 2500] },
  { pattern: /hotel|resort|stay|accommodation|apartment|فندق|فنادق|إقامة|شقة/i, typical: [900, 3500] },
  // Outfit and household anchors.
  { pattern: /laptop|phone|tv|appliance|espresso|coffee machine|جهاز|لابتوب|جوال/i, typical: [1200, 5000] },
  { pattern: /dress|gown|abaya|thobe|thoub|bisht|mashlah|suit|coat|jacket|فستان|عباية|عباءة|ثوب|بشت|مشلح|بدلة/i, typical: [400, 1500] },
  { pattern: /jewel|gold|diamond|مجوهرات|ذهب|ألماس/i, typical: [800, 4000] },
  { pattern: /watch|ساعة/i, typical: [400, 2000] },
  // Mid-weight companions.
  { pattern: /bag|handbag|clutch|purse|حقيبة|شنطة/i, typical: [250, 1200] },
  { pattern: /shoes|heels|sneaker|boots|حذاء|أحذية/i, typical: [250, 900] },
  { pattern: /perfume|fragrance|oud|عطر|عود|بخور/i, typical: [200, 900] },
  { pattern: /coffee|beans|roast|قهوة|بن/i, typical: [80, 300] },
  { pattern: /serum|cream|moisturi|cleanser|sunscreen|makeup|سيروم|كريم|غسول|واقي|مكياج/i, typical: [90, 400] },
  { pattern: /tour|excursion|activity|attraction|ticket|guide|جولة|نشاط|معالم|مرشد/i, typical: [120, 600] },
  { pattern: /transfer|airport|taxi|مواصلات|توصيل|مطار/i, typical: [80, 300] },
  { pattern: /insurance|تأمين/i, typical: [60, 250] },
  { pattern: /luggage storage|left luggage|حفظ الأمتعة/i, typical: [30, 100] },
  { pattern: /suitcase|luggage|حقيبة سفر|شنطة سفر/i, typical: [200, 800] },
  // Small add-ons.
  { pattern: /esim|\bsim\b|شريحة/i, typical: [30, 120] },
  { pattern: /socks|scarf|belt|جوارب|وشاح|حزام/i, typical: [40, 200] },
];

/** Anything unrecognised: a mid-range purchase, neither anchor nor add-on. */
const DEFAULT_TYPICAL: [number, number] = [150, 600];

/**
 * Gulf currencies are pegged to the dollar, so these rates are fixed policy
 * rather than a market quote that goes stale — converting a typical range
 * between them is arithmetic, not a guess. The euro floats; its rate is an
 * approximation, which is acceptable only because everything derived from
 * this table is presented as a typical range in the first place.
 */
const SAR_PER_UNIT: Record<string, number> = {
  SAR: 1,
  AED: 1.021,
  QAR: 1.03,
  KWD: 12.22,
  BHD: 9.95,
  OMR: 9.74,
  USD: 3.75,
  EUR: 4.05,
};

/**
 * The typical range for a piece, in the shopper's own currency.
 *
 * Returns null for a currency with no rate on file rather than converting at
 * a made-up one.
 */
export function typicalRange(piece: string, currency: string): [number, number] | null {
  const rate = SAR_PER_UNIT[currency.toUpperCase()];
  if (!rate) return null;
  const profile = PIECE_PROFILES.find((p) => p.pattern.test(piece));
  const [min, max] = profile ? profile.typical : DEFAULT_TYPICAL;
  return [roundAllowance(min / rate), roundAllowance(max / rate)];
}

/**
 * Whether a basket piece is the air ticket — the one piece of a trip whose
 * real price we can actually look up, so it is the one that gets spent at its
 * true cost rather than at a share of the budget.
 */
export function isFlightPiece(piece: string): boolean {
  return /flight|airfare|air ticket|plane|طيران|تذكرة\s*طيران|تذاكر\s*طيران/i.test(piece);
}

/**
 * How much of the budget a piece should attract, relative to its neighbours.
 *
 * The midpoint of its typical range: the split then follows what things
 * actually cost rather than a hand-assigned importance score.
 */
function weightFor(piece: string): number {
  const profile = PIECE_PROFILES.find((p) => p.pattern.test(piece));
  const [min, max] = profile ? profile.typical : DEFAULT_TYPICAL;
  return (min + max) / 2;
}

/** Rounds to something a shopper would say out loud rather than 483.33. */
function roundAllowance(value: number): number {
  if (value >= 1000) return Math.round(value / 50) * 50;
  if (value >= 200) return Math.round(value / 10) * 10;
  if (value >= 50) return Math.round(value / 5) * 5;
  return Math.max(1, Math.round(value));
}

/**
 * Divides the budget across the pieces of a basket, heavier pieces first.
 *
 * The rounding is deliberately applied per piece and not reconciled back to
 * the exact total: an allocation is guidance for what to shop for, and a
 * shopper reading "≈600 for the dress, ≈300 for the bag, ≈100 for the shoes"
 * is better served by round numbers than by a set that sums to the riyal.
 *
 * Anything in `known` is a price that was actually looked up — today that
 * means a live fare. Those come off the top at their real value and only the
 * remainder is divided, which is the whole point of merging travel with
 * physical goods in one basket: once the flight is known to cost 793, the
 * question is what the other 1,200 buys, not what a notional five-parts share
 * of the total might have been.
 */
export function allocateBudget(
  budget: Budget,
  pieces: string[],
  known: KnownPrice[] = [],
): BudgetSlice[] {
  return planBudget(budget, pieces, known).slices;
}

/**
 * The full picture: the split, what was already committed to real prices, and
 * whether those prices have eaten the budget on their own.
 *
 * That last case is why this returns a plan rather than just slices. A flight
 * that costs more than the entire stated budget is the single most useful
 * thing to tell a shopper, and silently handing back allowances of zero for
 * everything else would bury it.
 */
export function planBudget(
  budget: Budget,
  pieces: string[],
  known: KnownPrice[] = [],
): BudgetPlan {
  const cleaned = pieces.map((p) => p.trim()).filter(Boolean);
  const base: BudgetPlan = {
    total: budget.amount,
    currency: budget.currency,
    isCeiling: budget.isCeiling,
    slices: [],
    committed: 0,
    overBudget: false,
  };
  if (cleaned.length === 0) return base;

  // A real price in another currency is not usable here: there is no exchange
  // rate source in the project, and converting at a guessed rate would produce
  // a confidently wrong allowance. Such a price is ignored for the split and
  // the piece falls back to a weighted share.
  const knownFor = new Map<string, number>();
  for (const k of known) {
    if (!k.piece || !Number.isFinite(k.amount) || k.amount <= 0) continue;
    if (k.currency.toUpperCase() !== budget.currency.toUpperCase()) continue;
    knownFor.set(k.piece.trim().toLowerCase(), k.amount);
  }

  const committed = cleaned.reduce(
    (sum, piece) => sum + (knownFor.get(piece.toLowerCase()) ?? 0),
    0,
  );
  const remainder = budget.amount - committed;
  const open = cleaned.filter((piece) => !knownFor.has(piece.toLowerCase()));

  const weights = open.map(weightFor);
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const slices = cleaned.map((piece) => {
    const real = knownFor.get(piece.toLowerCase());
    if (real !== undefined) {
      return { piece, amount: real, currency: budget.currency, isRealPrice: true };
    }
    const i = open.indexOf(piece);
    const share =
      remainder > 0 && totalWeight > 0 ? (remainder * weights[i]) / totalWeight : 0;
    // Zero has to survive rounding. roundAllowance never returns less than 1,
    // which is right for a real allowance but wrong here: when the fare has
    // already spent the budget there is nothing left for the hotel, and "1
    // SAR" reads as an allowance rather than as none.
    return {
      piece,
      amount: share > 0 ? roundAllowance(share) : 0,
      currency: budget.currency,
    };
  });

  return { ...base, slices, committed, overBudget: remainder <= 0 };
}

/**
 * The budget as an instruction the assistant can follow, in its reply language.
 *
 * Written as a hard constraint rather than a hint: a shopper who names a
 * number and is then shown a basket that ignores it has been given a worse
 * answer than one who was told plainly that nothing fits.
 */
export function describeBudget(budget: Budget, locale: "en" | "ar"): string {
  const amount = budget.amount.toLocaleString(locale === "ar" ? "ar-SA" : "en-US");

  if (locale === "ar") {
    const limit = budget.isCeiling
      ? `الميزانية القصوى التي حدّدها المستخدم: ${amount} ${budget.currency}.`
      : `الميزانية التي ذكرها المستخدم: ${amount} ${budget.currency} تقريباً.`;
    return `\n${limit} تعامل معها كقيد حقيقي.
- عند استدعاء build_bundle لمجموعة، ستُعيد لك الأداة حقل budget_plan يحتوي على المبلغ المخصّص لكل قطعة. اذكر هذه الأرقام كما هي ولا تعِد حسابها بنفسك — النظام هو من يوزّع الميزانية، لا أنت.
- إن لم تستدعِ build_bundle، وزّع المبلغ بنفسك حسب أهمية كل قطعة (القطعة الأساسية تأخذ النصيب الأكبر) واذكر المبلغ التقريبي لكل قطعة.
- ميّز بين ثلاثة أمور: "المبلغ المخصّص" هو ما يمكن إنفاقه على القطعة، و"السعر الحقيقي" هو ما تكلّفه فعلاً (متاح لك لأسعار الطيران عبر get_flight_prices، ولأي شريك تحمل نتيجته حقل "price")، و"النطاق المعتاد" (typical_range) هو ما يكلّفه هذا النوع من المنتجات عادةً في السوق.
- يمكنك ذكر النطاق المعتاد، لكن دائماً كنطاق ودائماً بوصفه "عادةً" ("فساتين السهرة عادةً بين ٤٠٠ و٩٠٠ ريال"). ولا تربطه أبداً بمتجر بعينه: أنت لا تعرف كم يطلب متجر محدد، وكتابة "هذا الفستان بحوالي ٤٨٠ ريال" اختراع لسعر. وإذا لم تحمل نتيجة الشريك حقل price فأنت لا تملك سعراً لذلك الشريك إطلاقاً.
- إن كانت الميزانية أقل من أن تغطي الطلب كاملاً — وخاصة إذا كان سعر الطيران وحده يستهلكها — قل ذلك بصراحة واقترح القطع التي تستحق الأولوية.`;
  }

  const limit = budget.isCeiling
    ? `The shopper's maximum budget is ${amount} ${budget.currency}.`
    : `The shopper's stated budget is about ${amount} ${budget.currency}.`;
  return `\n${limit} Treat it as a real constraint.
- When you call build_bundle for a set, the tool result carries a budget_plan giving the allowance for each piece. Quote those figures as given and do not recalculate them — the system does the splitting, not you.
- If you are not calling build_bundle, divide the budget yourself by how much each piece normally costs (the main piece takes the largest share) and state the approximate allowance for each piece.
- Keep three things distinct. An ALLOWANCE is what the shopper may spend on that piece. A REAL PRICE is what something actually costs — you have those for flights through get_flight_prices, and for any partner whose result carries a "price" field. A TYPICAL RANGE ("typical_range" in the plan) is what that KIND of item usually costs across the market.
- You may quote a typical range, but always as a range and always as typical ("evening dresses usually run 400-900 SAR"). Never attach it to a named partner: you do not know what any particular shop charges, and writing "this dress is around 480 SAR" is inventing a price. If a partner's result has no price field, you have no price for that partner — full stop.
- If the budget cannot cover the whole request — especially when the fare alone consumes it — say so plainly and recommend which pieces to prioritise.`;
}
