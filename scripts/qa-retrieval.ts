/**
 * Retrieval QA for the assistant, covering the behaviours the client asked
 * for: precise category matching, complete sets, strict binding of every
 * named partner to a real sheet row, and an honest empty answer when the
 * catalog has nothing.
 *
 * Run against a running server:
 *   npx tsx scripts/qa-retrieval.ts [baseUrl]
 *
 * Each case declares what it expects. `expectCards: false` means the correct
 * outcome is no product cards at all — a greeting or an item no partner sells
 * must not produce a recommendation.
 */
import "dotenv/config";

const baseUrl = process.argv[2] || "http://localhost:3000";

type Case = {
  name: string;
  query: string;
  locale: "en" | "ar";
  expectCards: boolean;
  /** Every returned partner must belong to one of these categories. */
  expectCategories?: string[];
  /** A complete set: expect a bundle placeholder or several distinct cards. */
  expectSet?: boolean;
};

const CASES: Case[] = [
  { name: "hotel (precise, travel)", query: "hotel in Phuket", locale: "en", expectCards: true, expectCategories: ["travel"] },
  { name: "flight (precise, travel)", query: "flight to London", locale: "en", expectCards: true, expectCategories: ["travel"] },
  { name: "abaya (precise, fashion)", query: "embroidered abaya", locale: "en", expectCards: true, expectCategories: ["fashion"] },
  { name: "handbag (precise, fashion)", query: "an evening handbag", locale: "en", expectCards: true, expectCategories: ["fashion"] },
  { name: "sunscreen (skincare)", query: "best sunscreen for oily skin", locale: "en", expectCards: true, expectCategories: ["skincare", "beauty"] },
  { name: "mascara (beauty)", query: "recommend a mascara", locale: "en", expectCards: true, expectCategories: ["beauty"] },
  { name: "coffee (home)", query: "coffee beans for espresso at home", locale: "en", expectCards: true, expectCategories: ["home"] },
  { name: "full outfit (set)", query: "I need a full outfit for a wedding next week", locale: "en", expectCards: true, expectSet: true },
  { name: "cross-sell", query: "Recommend an embroidered abaya and something to go with it", locale: "en", expectCards: true, expectSet: true, expectCategories: ["fashion", "beauty"] },
  { name: "full trip (set)", query: "plan a full week trip to Dubai", locale: "en", expectCards: true, expectSet: true, expectCategories: ["travel"] },
  { name: "perfume AR", query: "انصحيني بعطر صيفي خفيف", locale: "ar", expectCards: true, expectCategories: ["beauty"] },
  { name: "abaya AR", query: "أبحث عن عباية مطرزة أنيقة", locale: "ar", expectCards: true, expectCategories: ["fashion"] },
  { name: "trip AR (set)", query: "خطط لي رحلة كاملة إلى دبي مع الطيران والفندق", locale: "ar", expectCards: true, expectSet: true, expectCategories: ["travel"] },
  { name: "oily skin AR", query: "شي يناسب البشرة الدهنية", locale: "ar", expectCards: true, expectCategories: ["skincare", "beauty"] },
  // The client reported these coming back as "no suitable partner available"
  // despite matching Keyword_Tags existing in the sheet.
  { name: "thobe EN", query: "men's thobe", locale: "en", expectCards: true, expectCategories: ["fashion"] },
  { name: "thobe AR", query: "أبحث عن ثوب رجالي", locale: "ar", expectCards: true, expectCategories: ["fashion"] },
  { name: "shemagh AR", query: "أريد شماغ", locale: "ar", expectCards: true, expectCategories: ["fashion"] },
  { name: "dress AR", query: "أبحث عن فستان سهرة", locale: "ar", expectCards: true, expectCategories: ["fashion"] },
  { name: "no partner (pen)", query: "I want to buy a fountain pen", locale: "en", expectCards: false },
  // Was "car tyres". The client has since added Ideal Gifts, whose subcategory
  // is "Gifts & Car Accessories" and whose tags include "car accessories", so
  // a car query now has a genuine keyword match and returning it is correct
  // behaviour, not a hallucination. Swapped for something the catalog really
  // does not stock, so the case still tests what it was written to test.
  { name: "no partner (power tools)", query: "where can I buy a cordless drill", locale: "en", expectCards: false },
  { name: "greeting", query: "hello, how are you today?", locale: "en", expectCards: false },
  { name: "FAQ (knowledge base)", query: "what is Raghad AI?", locale: "en", expectCards: false },
];

type ChatResponse = {
  answer: string;
  products?: { id: string; name: string; affiliateUrl?: string; category: string }[];
  fallbackGrid?: boolean;
  isBundle?: boolean;
};

const RAW_URL = /https?:\/\/[^\s)]+/;
const CARD_MARKER = /\[\[(card|bundle):([\w-]+(?:\s*,\s*[\w-]+)*)\]\]/g;

async function ask(c: Case): Promise<{ res: ChatResponse; ms: number; status: number }> {
  const started = Date.now();
  const response = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({ query: c.query, locale: c.locale }),
  });
  const res = (await response.json()) as ChatResponse;
  return { res, ms: Date.now() - started, status: response.status };
}

function check(c: Case, res: ChatResponse): string[] {
  const problems: string[] = [];
  const products = res.products ?? [];

  const referenced = new Set<string>();
  for (const match of res.answer.matchAll(CARD_MARKER)) {
    match[2].split(",").map((id) => id.trim()).filter(Boolean).forEach((id) => referenced.add(id));
  }

  // Strict binding: an id in the reply that has no product behind it renders
  // as nothing, which is how a "recommendation" ends up with no way to buy it.
  const known = new Set(products.map((p) => p.id));
  const dangling = [...referenced].filter((id) => !known.has(id));
  if (dangling.length > 0) problems.push(`card id not backed by a product: ${dangling.join(", ")}`);

  if (products.some((p) => !p.affiliateUrl)) problems.push("a returned partner has no affiliate link");

  if (RAW_URL.test(res.answer)) problems.push("raw URL pasted into the answer text");

  if (c.expectCards && products.length === 0) problems.push("expected product cards, got none");

  // Partners in the payload are not partners on screen. A reply that names
  // stores in prose but places no [[card:ID]] renders as text with no buy
  // button, which looks like a working answer in the API response and like a
  // dead end to the shopper. The grid fallback counts, since that does render.
  if (c.expectCards && products.length > 0 && referenced.size === 0 && !res.fallbackGrid) {
    problems.push("partners returned but no card placeholder and no grid — nothing clickable would render");
  }
  if (!c.expectCards && products.length > 0) {
    problems.push(`expected no cards, got ${products.map((p) => p.name).join(", ")}`);
  }

  if (c.expectCategories && products.length > 0) {
    const wrong = products.filter((p) => !c.expectCategories!.includes(p.category));
    if (wrong.length > 0) {
      problems.push(
        `cross-category leak: ${wrong.map((p) => `${p.name} [${p.category}]`).join(", ")} (expected ${c.expectCategories.join("/")})`,
      );
    }
  }

  if (c.expectSet && products.length < 2) problems.push("expected a multi-piece set, got fewer than 2 partners");

  return problems;
}

async function main() {
  console.log(`QA against ${baseUrl}\n`);
  let passed = 0;
  const rows: string[] = [];

  for (const c of CASES) {
    try {
      const { res, ms, status } = await ask(c);
      if (status !== 200) {
        console.log(`FAIL  ${c.name} — HTTP ${status}`);
        rows.push(`| ${c.name} | HTTP ${status} | — | FAIL |`);
        continue;
      }
      const problems = check(c, res);
      const products = res.products ?? [];
      const summary = products.length > 0 ? products.map((p) => `${p.name}[${p.category}]`).join(", ") : "(no cards)";

      if (problems.length === 0) {
        passed++;
        console.log(`PASS  ${c.name}  ${ms}ms  ${summary}`);
        rows.push(`| ${c.name} | ${summary} | ${ms}ms | PASS |`);
      } else {
        console.log(`FAIL  ${c.name}  ${ms}ms  ${summary}`);
        problems.forEach((p) => console.log(`      - ${p}`));
        rows.push(`| ${c.name} | ${summary} | ${ms}ms | FAIL: ${problems.join("; ")} |`);
      }
    } catch (error) {
      console.log(`FAIL  ${c.name} — ${(error as Error).message}`);
      rows.push(`| ${c.name} | error | — | FAIL |`);
    }
  }

  console.log(`\n${passed}/${CASES.length} passed\n`);
  console.log("| Case | Partners returned | Time | Result |");
  console.log("| --- | --- | --- | --- |");
  rows.forEach((r) => console.log(r));

  process.exit(passed === CASES.length ? 0 : 1);
}

main();
