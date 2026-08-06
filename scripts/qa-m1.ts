/** M1 acceptance pass: budget-aware baskets, single grouped card block, new routing. */

export {};

type Reply = { answer: string; products: { id: string; name: string }[]; fallbackGrid?: boolean };

const BASE = process.env.QA_BASE ?? "http://localhost:3000";

type Case = {
  label: string;
  query: string;
  locale: "en" | "ar";
  history?: { role: "user" | "assistant"; content: string }[];
  expectBudgetWords?: string[];
  /** The assistant may honestly conclude nothing in the catalog fits. */
  declineAllowed?: boolean;
};

const CASES: Case[] = [
  {
    label: "EN basket + budget",
    query: "I need a full wedding outfit, my budget is 3000 SAR",
    locale: "en",
    expectBudgetWords: ["3,000", "3000", "SAR"],
  },
  {
    label: "AR basket + budget",
    query: "أريد إطلالة كاملة لحفل زفاف، ميزانيتي ٣٠٠٠ ريال",
    locale: "ar",
    expectBudgetWords: ["3", "ريال", "SAR"],
  },
  {
    label: "EN trip + ceiling budget",
    query: "Plan a full trip to Dubai for under 5000 SAR",
    locale: "en",
    expectBudgetWords: ["5,000", "5000", "SAR"],
  },
  {
    // The budget must survive into the follow-up that doesn't repeat it. The
    // number is not asserted here: this request can legitimately end with the
    // assistant declining every match (the only footwear partners in the
    // catalog are athletic, which is not an evening shoe), and a reply that
    // recommends nothing has no allowance to state. Carry-over is asserted in
    // qa-budget.ts, where it is deterministic.
    label: "budget carried from history",
    declineAllowed: true,
    query: "and what about shoes to go with it?",
    locale: "en",
    history: [
      { role: "user", content: "I need an evening dress, my budget is 2000 SAR" },
      { role: "assistant", content: "Here are three shops for an evening dress." },
    ],
  },
  { label: "routing: airport transfer", query: "I need an airport transfer in Dubai", locale: "en" },
  { label: "routing: yacht rental", query: "yacht rental for a day", locale: "en" },
  { label: "routing: contact lenses", query: "where can I buy contact lenses?", locale: "en" },
  { label: "routing: travel insurance", query: "travel insurance for my trip", locale: "en" },
  { label: "no budget stays clean", query: "I want a black evening dress", locale: "en" },
];

function cardBlocks(answer: string) {
  return [...answer.matchAll(/\[\[(card|bundle):([^\]]+)\]\]/g)].map((m) => ({
    kind: m[1],
    ids: m[2].split(",").map((s) => s.trim()).filter(Boolean),
    index: m.index ?? 0,
  }));
}

async function run() {
  let failures = 0;
  for (const c of CASES) {
    const res = await fetch(`${BASE}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: c.query, locale: c.locale, history: c.history ?? [] }),
    });
    const data = (await res.json()) as Reply;
    const answer = data.answer ?? "";
    const blocks = cardBlocks(answer);
    const firstCardAt = blocks.length > 0 ? blocks[0].index : answer.length;
    const textBefore = answer.slice(0, firstCardAt).replace(/\s/g, "").length;

    const budgetOk =
      !c.expectBudgetWords || c.expectBudgetWords.some((w) => answer.includes(w));
    // `declineAllowed` cases may legitimately end with no cards: the assistant
    // searched, judged every match unsuitable, and said so. That is the
    // honest-refusal path, not a retrieval failure — the only footwear
    // partners in the catalog are athletic, which is not an evening shoe.
    const ok = budgetOk && (blocks.length > 0 || data.products.length === 0 || Boolean(c.declineAllowed));
    if (!ok) failures++;

    console.log(`\n=== ${ok ? "PASS" : "FAIL"}  ${c.label}`);
    console.log(`    query:      ${c.query}`);
    console.log(`    stores:     ${data.products.map((p) => p.name).join(", ") || "(none)"}`);
    console.log(
      `    markers:    ${blocks.map((b) => `${b.kind}(${b.ids.length})`).join(" + ") || "(none)"}  | text chars before first: ${textBefore}`,
    );
    if (c.expectBudgetWords) console.log(`    budget shown: ${budgetOk ? "yes" : "NO"}`);
    const preview = answer.replace(/\[\[[^\]]+\]\]/g, "").replace(/\s+/g, " ").trim();
    console.log(`    reply:      ${preview.slice(0, 260)}…`);
  }
  console.log(`\n${CASES.length - failures}/${CASES.length} passed`);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
