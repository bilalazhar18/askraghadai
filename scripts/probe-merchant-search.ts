/**
 * Finds the real product-search URL for the large-catalogue partners.
 *
 * Only these matter for naming a product. A shopper told to look for "Tom Ford
 * Black Orchid" needs a partner who might actually carry it — Amazon, noon,
 * Namshi, Nazih — not a Salla boutique with forty of its own items, where the
 * search would open on an empty page and the recommendation would read as a
 * broken promise. Small merchants keep their plain partner card.
 *
 * Verification is differential: the same endpoint is asked for a real term and
 * for a nonsense one, and the two responses are compared. This is the only
 * check that survived contact with the live sites —
 *
 *   - status codes lie: Salla storefronts answer bots 403 and serve the full
 *     page anyway, so requiring 200 rejected every one of them;
 *   - "is the term echoed back" lies: any page that prints its own URL echoes
 *     it, including a homepage that ignored the query entirely;
 *   - "does it say no results" lies: a 404 page says "not found" too.
 *
 * Two responses of near-identical length mean the server ignored the query —
 * either the path is wrong or the store renders its results in the browser.
 * Neither is something we can verify, so neither gets a product link.
 */
import { writeFileSync } from "node:fs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const JUNK = "zqxwvtk";

/** Enough of a difference to mean the page actually ran the query. */
const MIN_DELTA = 1500;

/** {q} is replaced with the url-encoded term. */
const CANDIDATE_PATHS = [
  "/search?q={q}",
  "/search/?q={q}",
  "/?s={q}",
  "/search?query={q}",
  "/catalogsearch/result/?q={q}",
  "/pdsearch/{q}",
  "/wholesale?SearchText={q}",
  "/s?k={q}",
  "/en/search?q={q}",
  "/ar/search?q={q}",
];

/**
 * The partners worth a product search, with a term their catalogue should
 * genuinely match — a term that returns nothing would look identical to a
 * broken endpoint.
 */
const MERCHANTS: { origin: string; term: string; paths?: string[] }[] = [
  { origin: "https://www.amazon.sa", term: "perfume", paths: ["/s?k={q}"] },
  { origin: "https://www.noon.com", term: "perfume", paths: ["/saudi-en/search/?q={q}", "/search/?q={q}"] },
  { origin: "https://www.namshi.com", term: "dress", paths: ["/saudi-en/search/?q={q}", "/search?q={q}"] },
  { origin: "https://www.shein.com", term: "dress" },
  { origin: "https://best.aliexpress.com", term: "watch" },
  { origin: "https://en.bloomingdales.sa", term: "perfume" },
  { origin: "https://saudi.sharafdg.com", term: "laptop" },
  { origin: "https://nazih.sa", term: "عطر" },
  { origin: "https://eyewa.com", term: "sunglasses" },
  { origin: "https://theluxurycloset.com", term: "bag" },
  { origin: "https://www.patpat.com", term: "baby" },
  { origin: "https://www.stylevana.com", term: "serum" },
  { origin: "https://www.vperfumes.com", term: "perfume" },
  { origin: "https://perfumeco.shop", term: "عطر" },
  { origin: "https://www.voga-closet.com", term: "dress" },
  { origin: "https://miniso.com", term: "mug" },
  { origin: "https://www.samsung.com", term: "phone" },
  { origin: "https://www.nike.sa", term: "shoes" },
  { origin: "https://ae.puma.com", term: "shoes" },
  { origin: "https://ae.hm.com", term: "dress" },
  { origin: "https://www.underarmour.ae", term: "shoes" },
  { origin: "https://ae.scotch-soda.com", term: "shirt" },
  { origin: "https://ae.diesel.com", term: "jeans" },
  { origin: "https://dkny.com.kw", term: "bag" },
  { origin: "https://mamasandpapas.ae", term: "stroller" },
  { origin: "https://www.sedarglobal.com", term: "curtain" },
  { origin: "https://soukare.com", term: "serum" },
  { origin: "https://www.stylewe.com", term: "dress" },
  { origin: "https://noracora.com", term: "dress" },
  { origin: "https://metrobrazil.com", term: "shoes" },
  { origin: "https://www.yslbeauty.sa", term: "lipstick" },
  { origin: "https://www.thedealoutlet.com", term: "watch" },
];

async function fetchLength(url: string): Promise<{ status: number; length: number } | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30_000);
  try {
    const res = await fetch(url, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA } });
    const text = await res.text();
    return { status: res.status, length: text.length };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function verify(origin: string, path: string, term: string): Promise<{ ok: boolean; detail: string }> {
  const real = await fetchLength(origin + path.replace("{q}", encodeURIComponent(term)));
  if (!real) return { ok: false, detail: "unreachable" };
  const junk = await fetchLength(origin + path.replace("{q}", JUNK));
  if (!junk) return { ok: false, detail: "unreachable (control)" };
  const delta = Math.abs(real.length - junk.length);
  return {
    ok: delta >= MIN_DELTA,
    detail: `real=${real.status}/${real.length} junk=${junk.status}/${junk.length} delta=${delta}`,
  };
}

async function main() {
  const found: Record<string, string> = {};
  const failed: string[] = [];

  for (const merchant of MERCHANTS) {
    const paths = merchant.paths ?? CANDIDATE_PATHS;
    let hit: string | null = null;
    let lastDetail = "";
    for (const path of paths) {
      const result = await verify(merchant.origin, path, merchant.term);
      lastDetail = result.detail;
      if (result.ok) {
        hit = path;
        break;
      }
    }
    if (hit) {
      found[merchant.origin] = merchant.origin + hit;
      console.log(`OK    ${merchant.origin}${hit}   (${lastDetail})`);
    } else {
      failed.push(merchant.origin);
      console.log(`--    ${merchant.origin}   no verifiable search endpoint   (${lastDetail})`);
    }
  }

  console.log(`\nverified ${Object.keys(found).length}/${MERCHANTS.length}`);
  writeFileSync("scripts/merchant-search.json", `${JSON.stringify(found, null, 2)}\n`, "utf8");
  console.log("written to scripts/merchant-search.json");
  if (failed.length > 0) console.log(`unverified: ${failed.join(", ")}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
