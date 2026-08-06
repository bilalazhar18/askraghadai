/**
 * Joins the two probe results into the map the runtime actually uses.
 *
 *   search-endpoints.json   partner row → the merchant it lands on
 *   merchant-search.json    merchant   → its verified search URL
 *   ────────────────────────────────────────────────────────────────
 *   partner-search.generated.json   partner row → its search URL template
 *
 * Only partners that come out of this join can have a product named for them.
 * Everything else keeps its plain card, which is the point: the assistant may
 * only name a product when there is a verified place to go and look for it.
 *
 * Amazon and noon are added directly rather than probed — their rows are short
 * links (link.amazon/…, s.noon.com/…) with no merchant origin to resolve, and
 * their search URLs are known and verified separately.
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync, writeFileSync } from "node:fs";

const prisma = new PrismaClient();

const OUT = "src/lib/affiliates/partner-search.generated.json";

/** Verified above; the tag is the client's own, read out of his Amazon link. */
const AMAZON_SEARCH = "https://www.amazon.sa/s?k={q}&tag=askraghad50-21";
const NOON_SEARCH = "https://www.noon.com/saudi-en/search/?q={q}";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

type Endpoint = { id: string; name: string; family: string; affiliateUrl: string; merchantOrigin?: string };

/**
 * noon's affiliate short links carry their tracking as ordinary utm_* query
 * parameters — s.noon.com/_AJeeNuiOgg resolves to noon.com/saudi-en/ with
 * utm_source=C1000264L and friends attached. Those are read on any noon page,
 * so a search URL wearing the same parameters is still an attributed click.
 *
 * Each row is resolved separately: they are different short links and may
 * carry different campaign ids, and guessing one from another would silently
 * credit the wrong campaign.
 */
async function noonTemplate(affiliateUrl: string): Promise<string | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 40_000);
  try {
    const res = await fetch(affiliateUrl, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA } });
    await res.text();
    const resolved = new URL(res.url);
    const target = new URL(NOON_SEARCH.replace("{q}", "__Q__"));
    let carried = 0;
    for (const [key, value] of resolved.searchParams) {
      if (!/^utm_/i.test(key)) continue;
      target.searchParams.set(key, value);
      carried++;
    }
    if (carried === 0) return null; // no tracking to carry: not worth the click
    return target.toString().replace("__Q__", "{q}");
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const endpoints = JSON.parse(readFileSync("scripts/search-endpoints.json", "utf8")) as Endpoint[];
  const merchants = JSON.parse(readFileSync("scripts/merchant-search.json", "utf8")) as Record<string, string>;

  // Only partners that are still active — the duplicate cleanup retired 34.
  const active = new Set(
    (await prisma.product.findMany({ where: { active: true }, select: { id: true } })).map((p) => p.id),
  );

  const out: Record<string, string> = {};
  const byMerchant = new Map<string, number>();

  for (const row of endpoints) {
    if (!active.has(row.id)) continue;

    if (row.family === "amazon") {
      out[row.id] = AMAZON_SEARCH;
      byMerchant.set("amazon.sa", (byMerchant.get("amazon.sa") ?? 0) + 1);
      continue;
    }
    if (row.family === "noon") {
      const template = await noonTemplate(row.affiliateUrl);
      if (!template) {
        console.log(`  skipped ${row.name}: noon link carried no tracking to attach`);
        continue;
      }
      out[row.id] = template;
      byMerchant.set("noon.com", (byMerchant.get("noon.com") ?? 0) + 1);
      continue;
    }
    if (!row.merchantOrigin) continue;

    const template = merchants[row.merchantOrigin];
    if (!template) continue;

    out[row.id] = template;
    const host = new URL(row.merchantOrigin).host;
    byMerchant.set(host, (byMerchant.get(host) ?? 0) + 1);
  }

  console.log(`${Object.keys(out).length} of ${active.size} active partners can take a product search\n`);
  for (const [host, count] of [...byMerchant.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(2)}  ${host}`);
  }

  writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`, "utf8");
  console.log(`\nwritten to ${OUT}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
