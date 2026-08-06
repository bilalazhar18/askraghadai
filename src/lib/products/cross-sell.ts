/**
 * What naturally goes with what.
 *
 * Cross-selling used to depend on the model inventing the pieces of a set on
 * its own (identifyBundleComponents), which cost an extra round trip per
 * message and produced whatever the model felt like that turn — "veil" and
 * "clutch" for one wedding query, "gown" and "jewellery" for the next, with
 * no way to tell why. These rules are fixed, inspectable, and phrased in the
 * vocabulary the catalog actually uses, so the same request always suggests
 * the same companions and every one of them is a term the search can serve.
 *
 * They are suggestions, not requirements: each companion still has to survive
 * the ordinary relevance and geo gates, so a rule pointing at something the
 * catalog does not stock simply produces nothing.
 */

type ComplementRule = {
  /** Matched against the item phrase the assistant is searching for. */
  pattern: RegExp;
  /** Search phrases for things bought alongside it, best first. */
  complements: string[];
};

const COMPLEMENT_RULES: ComplementRule[] = [
  // --- Fashion: an outfit is a set of pieces, which is where cross-selling
  // earns the most. Arabic terms are matched too, since the assistant passes
  // through whatever wording the shopper used.
  {
    pattern: /abaya|عباية|عبايات|عباءة|kaftan|jalabiya/i,
    complements: ["handbag", "shoes", "perfume"],
  },
  {
    pattern: /dress|gown|فستان|فساتين|evening wear/i,
    complements: ["handbag", "shoes", "jewellery"],
  },
  {
    pattern: /bisht|mashlah|بشت|مشلح|thobe|thawb/i,
    complements: ["perfume", "watches"],
  },
  {
    pattern: /handbag|purse|clutch|tote|حقيبة|شنطة|حقائب/i,
    complements: ["shoes", "jewellery"],
  },
  {
    pattern: /shoe|shoes|heels|sandal|sneaker|حذاء|أحذية|احذية/i,
    complements: ["handbag"],
  },
  {
    pattern: /jewel|jewellery|jewelry|necklace|earring|مجوهرات|قلادة|أقراط/i,
    complements: ["watches", "perfume"],
  },
  {
    pattern: /watch|watches|ساعة|ساعات/i,
    complements: ["jewellery"],
  },

  // --- Travel: the client asked specifically for complete weekly packages,
  // and these are the pieces a trip is actually booked from.
  {
    pattern: /flight|flights|airline|airfare|طيران|تذاكر طيران/i,
    complements: ["hotel", "esim", "travel insurance", "activities"],
  },
  {
    pattern: /hotel|hotels|resort|accommodation|فندق|فنادق|إقامة/i,
    complements: ["flight", "esim", "activities"],
  },
  {
    pattern: /trip|holiday|vacation|itinerary|رحلة|سفر|عطلة/i,
    complements: ["flight", "hotel", "travel insurance", "airport transfer", "esim", "activities"],
  },
  // The practical pieces of a trip nobody remembers until the day. The client
  // asked for these by name: insurance, a clear airport transfer, somewhere to
  // leave bags between check-out and the flight home, and the case to pack it
  // all in. All four have real partners in the catalog.
  {
    pattern: /airport|transfer|pickup|taxi|مطار|توصيل|مواصلات/i,
    complements: ["hotel", "travel insurance"],
  },
  {
    pattern: /travel insurance|insurance|تأمين/i,
    complements: ["esim", "airport transfer"],
  },
  {
    pattern: /luggage storage|left luggage|store my bags|حفظ الحقائب|أمانات/i,
    complements: ["airport transfer", "activities"],
  },
  {
    pattern: /suitcase|luggage|travel bag|carry-on|cabin bag|حقيبة سفر|شنطة سفر|أمتعة/i,
    complements: ["travel accessories", "esim"],
  },
  {
    pattern: /esim|e-sim|sim card|شريحة/i,
    complements: ["travel insurance"],
  },
  {
    pattern: /activities|tours|attractions|tickets|جولات|أنشطة|تذاكر/i,
    complements: ["hotel", "esim"],
  },

  // --- Beauty and skincare: routines are inherently multi-step.
  {
    pattern: /perfume|fragrance|oud|عطر|عطور|بخور|عود/i,
    complements: ["makeup", "body lotion"],
  },
  {
    pattern: /makeup|mascara|lipstick|foundation|مكياج|مسكرا/i,
    complements: ["skincare", "perfume"],
  },
  {
    pattern: /cleanser|serum|moisturi|skincare|بشرة|سيروم|غسول/i,
    complements: ["sunscreen", "body lotion"],
  },
  {
    pattern: /sunscreen|spf|واقي شمس/i,
    complements: ["skincare", "body lotion"],
  },
  {
    pattern: /shampoo|conditioner|hair|شعر|شامبو/i,
    complements: ["body lotion"],
  },

  // --- Home and kids.
  {
    pattern: /coffee|espresso|barista|قهوة|إسبريسو/i,
    complements: ["kitchen", "home decor"],
  },
  {
    pattern: /kitchen|cookware|مطبخ/i,
    complements: ["home decor", "coffee"],
  },
  {
    pattern: /baby|newborn|toddler|رضع|طفل|مولود/i,
    complements: ["kids clothing", "toys"],
  },
  {
    pattern: /stroller|diaper|عربة أطفال|حفاض/i,
    complements: ["baby care", "kids clothing"],
  },
];

/** Search phrases for things typically bought alongside `item`. */
export function getComplements(item: string, limit = 3): string[] {
  const phrase = item.trim();
  if (!phrase) return [];

  const found: string[] = [];
  for (const rule of COMPLEMENT_RULES) {
    if (!rule.pattern.test(phrase)) continue;
    for (const complement of rule.complements) {
      // A rule can fire on both "abaya" and "dress" in one phrase; keep the
      // first mention of each companion and preserve rule order (best first).
      if (!found.includes(complement)) found.push(complement);
    }
  }
  return found.slice(0, limit);
}

/**
 * The pieces a "give me the whole thing" request breaks into.
 *
 * Distinct from getComplements: that answers "what else goes with this one
 * item", this answers "what is this set made of". A wedding outfit request
 * should search for the dress itself as well as the bag and shoes; a trip
 * should search for the flight as well as the hotel.
 */
const SET_RULES: ComplementRule[] = [
  {
    pattern: /outfit|look|طقم|إطلالة|اطلاله|wedding|زفاف|عرس|party|حفل/i,
    complements: ["evening dress", "handbag", "shoes", "perfume"],
  },
  {
    pattern: /abaya set|عباية كاملة|modest look/i,
    complements: ["abaya", "handbag", "shoes"],
  },
  // A trip is not just a flight and a bed. The client asked that every travel
  // plan carry its practical line items too, so the set is assembled from what
  // a traveller actually books: getting there, staying, being covered, getting
  // from the airport, staying connected, and something to do. Longer than the
  // other sets on purpose — the limit argument trims it per request.
  {
    pattern: /trip|travel|holiday|vacation|رحلة|سفر|خطة سفر/i,
    complements: [
      "flight",
      "hotel",
      "travel insurance",
      "airport transfer",
      "esim",
      "activities",
      "luggage storage",
      "suitcase",
    ],
  },
  {
    pattern: /skincare routine|routine|روتين/i,
    complements: ["cleanser", "serum", "sunscreen"],
  },
  {
    pattern: /nursery|baby essentials|مستلزمات الأطفال|تجهيز مولود/i,
    complements: ["baby care", "kids clothing", "toys"],
  },
  {
    pattern: /coffee corner|ركن القهوة|coffee setup/i,
    complements: ["coffee", "kitchen", "home decor"],
  },
];

/** Component search phrases for a full-set request, or [] if it isn't one. */
export function getSetComponents(query: string, limit = 4): string[] {
  const phrase = query.trim();
  if (!phrase) return [];

  for (const rule of SET_RULES) {
    if (rule.pattern.test(phrase)) return rule.complements.slice(0, limit);
  }
  return [];
}
