/**
 * Checks every partner link and reports what is genuinely dead.
 *
 * The client asked for his sheet to be cleaned of broken, expired and
 * duplicate rows. Which rows those are is not a judgement call worth making
 * from a name — a store can look abandoned and still pay commission, and a
 * link can look fine and resolve to a parked domain. So each link is actually
 * fetched and classified, and the result is a list he can approve before
 * anything is deleted.
 *
 * Nothing is written or deleted here. This only produces the evidence.
 *
 * Classification:
 *   dead-dns      the domain does not resolve at all — the shop is gone
 *   dead-http     404 / 410 / 5xx — the link is broken
 *   no-link       the row has no usable http(s) link
 *   parked        resolves, but to a domain-for-sale or expired-programme page
 *   duplicate     another active row is the same store (retrieval's own key)
 *   ok            reachable
 */
import { PrismaClient } from "@prisma/client";
import { writeFileSync } from "node:fs";

const prisma = new PrismaClient();

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** Same key retrieval uses, so "duplicate" means what the search engine thinks. */
const storeKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Phrases that mean the destination is not a shop any more. */
const PARKED = [
  /this domain is for sale/i,
  /buy this domain/i,
  /domain (?:is )?(?:expired|parked)/i,
  /offer (?:is )?(?:no longer|not) available/i,
  /campaign (?:has )?(?:ended|expired)/i,
  /program(?:me)? (?:has )?ended/i,
  /الموقع غير متوفر/,
  /انتهى العرض/,
];

type Verdict = "ok" | "dead-dns" | "dead-http" | "no-link" | "parked" | "unreachable";

type Report = {
  id: string;
  name: string;
  source: string;
  category: string;
  subcategory: string | null;
  url: string | null;
  verdict: Verdict;
  active?: boolean;
  status?: number;
  finalUrl?: string;
  duplicateOf?: string;
};

async function check(url: string): Promise<{ verdict: Verdict; status?: number; finalUrl?: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30_000);
  try {
    const res = await fetch(url, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA } });
    const text = await res.text().catch(() => "");
    if (PARKED.some((re) => re.test(text))) {
      return { verdict: "parked", status: res.status, finalUrl: res.url };
    }
    // 403 is not death: several Salla storefronts answer bots 403 and serve
    // the page anyway. Only genuinely missing or broken pages count.
    if (res.status === 404 || res.status === 410 || res.status >= 500) {
      return { verdict: "dead-http", status: res.status, finalUrl: res.url };
    }
    return { verdict: "ok", status: res.status, finalUrl: res.url };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // A name that does not resolve is a shop that no longer exists, which is
    // different from one that timed out under load.
    if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(message)) return { verdict: "dead-dns" };
    return { verdict: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= items.length) return;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function main() {
  // Every row, not only the live ones. The client asked for the whole sheet
  // reviewed — an inactive row with a dead link is still a row he is carrying,
  // and one he switched off by mistake should be found too.
  const ALL = process.argv.includes("--all");
  const products = await prisma.product.findMany({
    where: ALL ? {} : { active: true },
    select: { id: true, nameEn: true, source: true, category: true, subcategory: true, affiliateUrl: true, active: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  console.log(`checking ${products.length} ${ALL ? "rows (all, including switched-off)" : "active partners"}…`);

  const seen = new Map<string, string>();
  const duplicates = new Map<string, string>();
  for (const p of products) {
    const key = storeKey(p.nameEn);
    const first = seen.get(key);
    if (first) duplicates.set(p.id, first);
    else seen.set(key, p.nameEn);
  }

  let done = 0;
  const reports = await mapWithConcurrency(products, 8, async (p): Promise<Report> => {
    const base: Report = {
      id: p.id,
      name: p.nameEn,
      source: p.source,
      category: p.category,
      subcategory: p.subcategory,
      url: p.affiliateUrl,
      verdict: "ok",
      active: p.active,
      duplicateOf: duplicates.get(p.id),
    };
    if (!p.affiliateUrl || !/^https?:\/\//i.test(p.affiliateUrl)) {
      done++;
      return { ...base, verdict: "no-link" };
    }
    const result = await check(p.affiliateUrl);
    done++;
    if (done % 25 === 0) console.log(`  …${done}/${products.length}`);
    return { ...base, ...result };
  });

  const counts = reports.reduce<Record<string, number>>((acc, r) => ((acc[r.verdict] = (acc[r.verdict] ?? 0) + 1), acc), {});
  console.log("\nverdicts:", counts);
  console.log(`duplicates (same store as an earlier row): ${duplicates.size}`);

  const problems = reports.filter((r) => r.verdict !== "ok" || r.duplicateOf);
  console.log(`\n${problems.length} rows worth removing or fixing:\n`);
  for (const r of problems) {
    const why = r.duplicateOf && r.verdict === "ok" ? `duplicate of "${r.duplicateOf}"` : r.verdict;
    console.log(`  ${r.name.padEnd(34)} [${r.source}]${r.active === false ? " (already off)" : ""} ${why}${r.status ? ` (${r.status})` : ""}`);
  }

  writeFileSync("scripts/catalog-audit.json", `${JSON.stringify(reports, null, 2)}\n`, "utf8");
  console.log("\nfull report: scripts/catalog-audit.json");
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
