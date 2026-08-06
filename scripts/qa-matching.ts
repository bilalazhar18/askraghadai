/**
 * QA for the four matching fixes: apparel coverage, in-category routing,
 * store rotation, and reproducibility.
 *
 * Run against local (default) or production with QA_BASE.
 */

export {};

type Reply = { answer: string; products: { id: string; name: string; category?: string }[] };

const BASE = process.env.QA_BASE ?? "http://localhost:3000";

async function ask(query: string, locale: "en" | "ar"): Promise<Reply> {
  const res = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, locale }),
  });
  return (await res.json()) as Reply;
}

/** Everyday garments that returned nothing before — none appear in any row's keywords. */
const APPAREL: { q: string; locale: "en" | "ar" }[] = [
  { q: "pants", locale: "en" },
  { q: "I need jeans", locale: "en" },
  { q: "a white shirt", locale: "en" },
  { q: "winter coat", locale: "en" },
  { q: "بنطلون", locale: "ar" },
  { q: "أريد قميص رجالي", locale: "ar" },
  { q: "جاكيت شتوي", locale: "ar" },
  { q: "تنورة طويلة", locale: "ar" },
];

/** Must never return a store from another category. */
const FASHION_ONLY = new Set(["fashion"]);

async function main() {
  let fails = 0;

  console.log("— Apparel coverage + category routing —");
  const leaders: string[] = [];
  for (const c of APPAREL) {
    const r = await ask(c.q, c.locale);
    const names = r.products.map((p) => p.name);
    const cats = [...new Set(r.products.map((p) => p.category).filter(Boolean))] as string[];
    const stray = cats.filter((cat) => !FASHION_ONLY.has(cat));
    const ok = names.length > 0 && stray.length === 0;
    if (!ok) fails++;
    if (names[0]) leaders.push(names[0]);
    console.log(
      `  ${ok ? "PASS" : "FAIL"}  ${c.q.padEnd(22)} -> ${names.slice(0, 3).join(", ") || "(none)"}${
        stray.length ? `   STRAY CATEGORY: ${stray.join(",")}` : ""
      }`,
    );
  }

  console.log("\n— Rotation: different questions should not all lead with the same store —");
  const distinct = new Set(leaders);
  const rotationOk = distinct.size >= Math.min(3, leaders.length);
  if (!rotationOk) fails++;
  console.log(
    `  ${rotationOk ? "PASS" : "FAIL"}  ${distinct.size} distinct lead stores across ${leaders.length} apparel queries: ${[...distinct].join(", ")}`,
  );

  console.log("\n— Reproducibility: the same question twice must be identical —");
  const a = await ask("evening dress", "en");
  const b = await ask("evening dress", "en");
  const same = JSON.stringify(a.products.map((p) => p.id)) === JSON.stringify(b.products.map((p) => p.id));
  if (!same) fails++;
  console.log(`  ${same ? "PASS" : "FAIL"}  ${a.products.map((p) => p.name).join(", ")}`);

  console.log("\n— Unstocked items must still return nothing rather than a wrong store —");
  // "car tyres" was here until the client added Ideal Gifts, whose tags
  // include "car accessories" — matching it is now correct, not a miss.
  for (const q of ["a fountain pen", "a cordless drill"]) {
    const r = await ask(q, "en");
    const ok = r.products.length === 0;
    if (!ok) fails++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${q.padEnd(22)} -> ${r.products.map((p) => p.name).join(", ") || "(none)"}`);
  }

  console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
