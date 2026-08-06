/**
 * Works out, per partner, whether we can send a shopper to a search for a
 * specific product on that partner's own site — with the affiliate tracking
 * still attached.
 *
 * This is the groundwork for naming real products in chat. The assistant is
 * only allowed to name a product when there is a real, working destination
 * for it; everything this script cannot verify stays on the plain partner
 * card, which is the honest fallback.
 *
 * Nothing here writes to the database. It produces a JSON report to review
 * first — apply-search-endpoints.ts is what persists it.
 *
 * The verification is deliberately strict. Asking a store to search for a
 * nonsense token and checking the token comes BACK in the HTML is the only
 * cheap way to tell a real search endpoint from a site that happily answers
 * 200 to every path and quietly serves its homepage. A store that renders its
 * results in the browser rather than on the server will fail this check and
 * get no product deeplink — that is the intended outcome, not a bug: a button
 * that opens an empty page is worse than no button.
 */
import { PrismaClient } from "@prisma/client";
import { writeFileSync } from "node:fs";

const prisma = new PrismaClient();

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/** Nonsense on purpose: a page that echoes it back has genuinely read our query. */
const PROBE_TOKEN = "zqxwvtk";

/** Search paths, most common platform first. {q} is replaced with the token. */
const SEARCH_PATHS = [
  "/search?q={q}", // Shopify, Salla, Zid
  "/?s={q}", // WooCommerce
  "/catalogsearch/result/?q={q}", // Magento
  "/ar/search?q={q}",
  "/en/search?q={q}",
  "/search?query={q}", // some headless storefronts
  "/search/?q={q}",
];

/** Link families we recognise by hostname. */
const ADMITAD_PATH = /^\/g\/[a-z0-9]+\/?$/i;
const HASOFFERS_HOST = "go.urtrackinglink.com";
const TRAVELPAYOUTS_HOST = /(^|\.)tpx\.lv$/i;
const AMAZON_HOST = /(^|\.)(link\.amazon|amazon\.[a-z.]+)$/i;
const NOON_HOST = /(^|\.)noon\.com$/i;

type Family = "amazon" | "noon" | "hasoffers" | "admitad" | "direct" | "travel" | "unknown";

type Row = {
  id: string;
  name: string;
  affiliateUrl: string;
  family: Family;
  /** Where the shopper actually lands — the merchant's own origin. */
  merchantOrigin?: string;
  /** Full search URL template on the merchant, {q} = url-encoded query. */
  searchTemplate?: string;
  note?: string;
};

function classify(rawUrl: string): { family: Family; url: URL } | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const host = url.host.toLowerCase();
  if (AMAZON_HOST.test(host)) return { family: "amazon", url };
  if (NOON_HOST.test(host) || host === "s.noon.com") return { family: "noon", url };
  if (TRAVELPAYOUTS_HOST.test(host)) return { family: "travel", url };
  if (host === HASOFFERS_HOST) return { family: "hasoffers", url };
  if (ADMITAD_PATH.test(url.pathname)) return { family: "admitad", url };
  return { family: "direct", url };
}

async function head(url: string, timeoutMs = 25_000): Promise<{ status: number; finalUrl: string } | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA } });
    return { status: res.status, finalUrl: res.url };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function bodyContains(url: string, token: string, timeoutMs = 25_000): Promise<{ ok: boolean; status: number } | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA } });
    const text = await res.text();
    return { ok: res.ok && text.toLowerCase().includes(token.toLowerCase()), status: res.status };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Follows a tracking link to find the merchant the shopper actually lands on. */
async function resolveMerchantOrigin(row: Row, url: URL): Promise<string | undefined> {
  // Admitad already carries the destination in ulp= when the link was built
  // as a deeplink, which saves a round trip and is more reliable than the
  // redirect (the redirect can land on a country splash page).
  const ulp = url.searchParams.get("ulp");
  if (ulp) {
    try {
      return new URL(ulp).origin;
    } catch {
      /* fall through to the redirect */
    }
  }
  const resolved = await head(url.toString());
  if (!resolved) return undefined;
  try {
    return new URL(resolved.finalUrl).origin;
  } catch {
    return undefined;
  }
}

async function findSearchTemplate(origin: string): Promise<string | undefined> {
  for (const path of SEARCH_PATHS) {
    const probe = origin + path.replace("{q}", PROBE_TOKEN);
    const result = await bodyContains(probe, PROBE_TOKEN);
    if (result?.ok) return origin + path;
  }
  return undefined;
}

async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= items.length) return;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

async function main() {
  const products = await prisma.product.findMany({
    where: { active: true, affiliateUrl: { not: null } },
    select: { id: true, nameEn: true, affiliateUrl: true },
  });

  const rows: Row[] = [];
  for (const p of products) {
    const classified = classify(p.affiliateUrl!);
    if (!classified) {
      rows.push({ id: p.id, name: p.nameEn, affiliateUrl: p.affiliateUrl!, family: "unknown", note: "unparseable url" });
      continue;
    }
    rows.push({ id: p.id, name: p.nameEn, affiliateUrl: p.affiliateUrl!, family: classified.family });
  }

  console.log(`${rows.length} active partners`);
  const counts = rows.reduce<Record<string, number>>((acc, r) => ((acc[r.family] = (acc[r.family] ?? 0) + 1), acc), {});
  console.log("families:", counts);

  // Amazon and noon are handled by their own search URLs in the deeplink
  // builder, and travel partners sell bookings rather than products, so none
  // of them need probing.
  const needsProbe = rows.filter((r) => r.family === "hasoffers" || r.family === "admitad" || r.family === "direct");
  console.log(`probing ${needsProbe.length} partners…`);

  // Probing the same origin twice is wasted requests — several partners share
  // one merchant (the noon and Amazon storefront rows especially).
  const templateByOrigin = new Map<string, string | undefined>();

  let done = 0;
  await mapWithConcurrency(needsProbe, 6, async (row) => {
    const parsed = new URL(row.affiliateUrl);
    const origin = await resolveMerchantOrigin(row, parsed);
    if (!origin) {
      row.note = "merchant origin unresolved";
    } else {
      row.merchantOrigin = origin;
      if (!templateByOrigin.has(origin)) templateByOrigin.set(origin, await findSearchTemplate(origin));
      const template = templateByOrigin.get(origin);
      if (template) row.searchTemplate = template;
      else row.note = "no server-rendered search endpoint found";
    }
    done += 1;
    if (done % 10 === 0) console.log(`  …${done}/${needsProbe.length}`);
  });

  const withTemplate = rows.filter((r) => r.searchTemplate).length;
  console.log(`\nsearchable partners: ${withTemplate}/${needsProbe.length} probed`);
  console.log(`amazon: ${counts.amazon ?? 0} (own search), noon: ${counts.noon ?? 0} (own search), travel: ${counts.travel ?? 0} (skipped)`);

  const out = "scripts/search-endpoints.json";
  writeFileSync(out, JSON.stringify(rows, null, 2), "utf8");
  console.log(`report written to ${out}`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
