import { parseBudget, allocateBudget, planBudget, typicalRange } from "../src/lib/products/budget";

const CASES: [string, string | null][] = [
  ["I need a full wedding outfit, budget 3000 SAR", "3000 SAR"],
  ["full outfit under 1500 riyals", "1500 SAR"],
  ["a perfume for under $200", "200 USD"],
  ["plan a trip to Dubai, up to 5000 AED", "5000 AED"],
  ["around 2k SAR for a skincare routine", "2000 SAR"],
  ["ميزانيتي ٢٥٠٠ ريال لإطلالة كاملة", "2500 SAR"],
  ["أريد فستان سهرة بحدود 800 ريال", "800 SAR"],
  ["عطر بأقل من ٣٠٠ درهم", "300 AED"],
  ["I want a black evening dress", null],
  // A lump sum stated with its currency and no cue word at all.
  ["12000 SAR for Dubai: flights, hotel, an evening dress and a gift", "12000 SAR"],
  ["١٢٠٠٠ ريال لرحلة دبي مع إطلالة وهدية", "12000 SAR"],
  ["$300 for a gift for my wife", "300 USD"],
  // Numbers that are emphatically not budgets.
  ["size 40 shoes", null],
  ["3 nights in Dubai in September", null],
  ["فستان مقاس ٤٢", null],
  ["3 nights in Dubai", null],
  ["size 40 shoes", null],
  ["a gift for my mother", null],
];

let pass = 0;
for (const [query, expected] of CASES) {
  const b = parseBudget(query, "SA");
  const got = b ? `${b.amount} ${b.currency}` : null;
  const ok = got === expected;
  if (ok) pass++;
  console.log(
    `${ok ? "PASS" : "FAIL"}  ${String(got).padEnd(10)} (want ${String(expected).padEnd(10)}) ${b?.isCeiling ? "[ceiling]" : ""}  ${query}`,
  );
}
// Carry-over: a budget named earlier in the thread still applies to a
// follow-up that doesn't repeat it, and a new figure in the current message
// replaces it. This mirrors what the chat route does with history.
const HISTORY = [
  { role: "user" as const, content: "I need an evening dress, my budget is 2000 SAR" },
  { role: "assistant" as const, content: "Here are three shops." },
];

function budgetForTurn(current: string, history: typeof HISTORY) {
  return (
    parseBudget(current, "SA") ??
    [...history]
      .reverse()
      .filter((t) => t.role === "user")
      .reduce<ReturnType<typeof parseBudget>>((found, t) => found ?? parseBudget(t.content, "SA"), null)
  );
}

const carried = budgetForTurn("and what about shoes to go with it?", HISTORY);
const replaced = budgetForTurn("actually my budget is 4000 SAR", HISTORY);
const carryOk = carried?.amount === 2000;
const replaceOk = replaced?.amount === 4000;
if (carryOk) pass++;
if (replaceOk) pass++;
console.log(`\n${carryOk ? "PASS" : "FAIL"}  carried from history -> ${carried?.amount} ${carried?.currency} (want 2000 SAR)`);
console.log(`${replaceOk ? "PASS" : "FAIL"}  current message overrides -> ${replaced?.amount} ${replaced?.currency} (want 4000 SAR)`);

console.log(`\n${pass}/${CASES.length + 2} passed`);

console.log("\nALLOCATION — 3000 SAR wedding outfit:");
const outfit = parseBudget("full wedding outfit, budget 3000 SAR", "SA")!;
for (const s of allocateBudget(outfit, ["evening dress", "handbag", "shoes", "perfume"])) {
  console.log(`  ${s.piece.padEnd(16)} ≈ ${s.amount} ${s.currency}`);
}

console.log("\nALLOCATION — 5000 AED Dubai trip:");
const trip = parseBudget("plan a trip to Dubai, up to 5000 AED", "AE")!;
for (const s of allocateBudget(trip, ["flight to Dubai", "hotel in Dubai", "eSIM", "airport transfer"])) {
  console.log(`  ${s.piece.padEnd(16)} ≈ ${s.amount} ${s.currency}`);
}

// A mixed basket — travel services and physical goods under one budget — with
// the fare known for real. The flight must be spent at its actual cost and
// only the remainder divided; the whole point is that the shopper's other
// pieces grow when the fare comes in cheap.
console.log("\nPLAN — 12,000 SAR Dubai trip, fare known at 793 SAR:");
const mixed = parseBudget("12000 SAR for Dubai: flights, hotel, an evening dress and a gift", "SA")!;
const PIECES = ["flight to Dubai", "hotel in Dubai", "evening dress", "gift for my mother"];
const withFare = planBudget(mixed, PIECES, [
  { piece: "flight to Dubai", amount: 793, currency: "SAR" },
]);
for (const s of withFare.slices) {
  const label = s.isRealPrice ? "real price" : "allowance ";
  console.log(`  ${s.piece.padEnd(18)} ${label} ${s.amount} ${s.currency}`);
}

const fareIsReal = withFare.slices[0]?.isRealPrice === true && withFare.slices[0]?.amount === 793;
const remainderSplit = withFare.slices.slice(1).reduce((sum, s) => sum + s.amount, 0);
// Rounding is per piece and deliberately not reconciled, so the split lands
// near the remainder rather than exactly on it.
const remainderOk = Math.abs(remainderSplit - (12000 - 793)) <= 200;
console.log(`${fareIsReal ? "PASS" : "FAIL"}  fare kept at its real 793, not averaged`);
console.log(`${remainderOk ? "PASS" : "FAIL"}  remaining pieces split ${remainderSplit} of ${12000 - 793}`);

// The case worth getting right: the fare alone eats the budget.
const tight = parseBudget("budget 600 SAR for a trip to Dubai", "SA")!;
const over = planBudget(tight, ["flight to Dubai", "hotel in Dubai"], [
  { piece: "flight to Dubai", amount: 793, currency: "SAR" },
]);
const overOk = over.overBudget && over.slices[1]?.amount === 0;
console.log(`${overOk ? "PASS" : "FAIL"}  600 SAR budget vs 793 fare -> overBudget=${over.overBudget}, hotel allowance ${over.slices[1]?.amount}`);

// A fare in another currency cannot be spent against a SAR budget, and there
// is no exchange rate in the project — the piece falls back to a share.
const foreign = planBudget(mixed, PIECES, [
  { piece: "flight to Dubai", amount: 210, currency: "USD" },
]);
const foreignOk = foreign.slices[0]?.isRealPrice !== true && foreign.committed === 0;
console.log(`${foreignOk ? "PASS" : "FAIL"}  USD fare ignored against a SAR budget (no invented conversion)`);

// Typical ranges — the estimate used when no source carries a real price.
console.log("\nTYPICAL RANGES (SAR):");
for (const piece of ["flight to Dubai", "hotel in Dubai", "evening dress", "eSIM", "travel insurance", "handbag", "a gift"]) {
  const r = typicalRange(piece, "SAR");
  console.log(`  ${piece.padEnd(18)} ${r ? `${r[0]}-${r[1]}` : "(no rate)"}`);
}

// The ranges must order the way real spending does: a fare outweighs an eSIM
// by a wide margin. The split now runs on these, so wrong ordering means
// wrong allowances everywhere.
const fareRange = typicalRange("flight to Dubai", "SAR")!;
const esimRange = typicalRange("eSIM", "SAR")!;
const orderOk = fareRange[0] > esimRange[1] * 4;
console.log(`${orderOk ? "PASS" : "FAIL"}  fare range sits far above an eSIM (${fareRange[0]} vs ${esimRange[1]})`);

// Pegged currencies convert; an unknown one returns nothing rather than a
// figure invented at a guessed rate.
const aed = typicalRange("evening dress", "AED");
const unknown = typicalRange("evening dress", "JPY");
const convertOk = Boolean(aed) && aed![0] < 400 && unknown === null;
console.log(`${convertOk ? "PASS" : "FAIL"}  AED conversion ${aed?.[0]}-${aed?.[1]}, unknown currency -> ${unknown}`);

// A real price on the partner row beats the estimate — the client's "fetch it
// directly when the source has it".
const priced = planBudget(mixed, PIECES, [
  { piece: "evening dress", amount: 640, currency: "SAR" },
]);
const dress = priced.slices.find((s) => s.piece === "evening dress");
const pricedOk = dress?.isRealPrice === true && dress.amount === 640;
console.log(`${pricedOk ? "PASS" : "FAIL"}  a partner's real price is spent as-is (${dress?.amount})`);
