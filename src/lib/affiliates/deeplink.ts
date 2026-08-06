/**
 * Turns "Tom Ford Black Orchid" into a tracked link that opens that search on
 * a partner's own storefront.
 *
 * This is what lets the assistant name a real product without inventing a
 * shop to buy it from. The client's older build named four perfumes and sent
 * the shopper to Sephora, Abdul Samad Al Qurashi, Bloomingdale's and a store
 * called "متجر العطور الفاخرة" — three of which pay him nothing and one of
 * which does not exist. Naming the product but routing it through a partner he
 * is actually paid for is the honest version of the same answer.
 *
 * Nothing here claims stock or price. A search URL promises only that we
 * looked; the assistant's wording has to match that (see the prompt rules).
 *
 * Every family below was verified against the live links, because they do not
 * behave alike:
 *
 *   amazon     his own associate tag, recovered from his link.amazon short
 *              link — amazon.sa/s?k=…&tag=askraghad50-21 returns 200.
 *   hasoffers  go.urtrackinglink.com honours &url=, verified by watching it
 *              land on the deep path rather than the advertiser's homepage.
 *   admitad    honours ?ulp=, but ONLY when the destination is on the
 *              advertiser's own domain — pointing it at the wrong host
 *              silently drops you on the homepage with tracking intact but
 *              the search lost.
 *   direct     the merchant's own domain with the affiliate's query params
 *              (a_aid / a_bid for the linkaraby network, or utm_*), which are
 *              read on any page of the site, not just the landing page.
 *
 * A partner with no verified search endpoint returns null and keeps its plain
 * card. That is deliberate: a button that opens an empty results page is worse
 * than no button.
 */
import searchTemplates from "./partner-search.generated.json";

/** productId → search URL template for that partner, with {q} for the term. */
const TEMPLATES = searchTemplates as Record<string, string>;

/**
 * The client's Amazon Associates tag. Read out of his own affiliate link
 * rather than typed from memory: link.amazon/B0esYlcLY resolves to
 * amazon.sa/…?tag=askraghad50-21. Overridable, since a tag can be reissued.
 */
const AMAZON_TAG = process.env.AMAZON_ASSOCIATE_TAG?.trim() || "askraghad50-21";

/** Admitad sub-id, so product-search clicks are separable in his reports. */
const ADMITAD_SUBID = "raghad";

const HASOFFERS_HOST = "go.urtrackinglink.com";
const ADMITAD_PATH = /^\/g\/[a-z0-9]+\/?$/i;
const AMAZON_HOST = /(^|\.)(link\.amazon|amazon\.[a-z.]+)$/i;
const NOON_HOST = /(^|\.)noon\.com$/i;

/** Tracking parameters that must survive onto the deep link. */
const TRACKING_PARAMS = ["a_aid", "a_bid", "utm_source", "utm_medium", "utm_campaign", "utm_content", "ref", "subid"];

export type DeeplinkFamily = "amazon" | "hasoffers" | "admitad" | "direct" | "unsupported";

export function deeplinkFamily(affiliateUrl: string): DeeplinkFamily {
  let url: URL;
  try {
    url = new URL(affiliateUrl);
  } catch {
    return "unsupported";
  }
  const host = url.host.toLowerCase();
  // noon is grouped with Amazon because both templates are already complete:
  // Amazon's carries the associate tag, noon's carries the utm_* parameters
  // lifted from that row's own short link at build time. Neither needs the
  // affiliate URL wrapped around it.
  if (AMAZON_HOST.test(host) || NOON_HOST.test(host)) return "amazon";
  if (host === HASOFFERS_HOST) return "hasoffers";
  if (ADMITAD_PATH.test(url.pathname)) return "admitad";
  if (/(^|\.)tpx\.lv$/i.test(host)) return "unsupported"; // travel booking, not products
  return "direct";
}

/** True when this partner can take a shopper to a search for a named product. */
export function supportsProductSearch(productId: string): boolean {
  return Boolean(TEMPLATES[productId]);
}

/**
 * A tracked link to the partner's own results for `query`, or null when this
 * partner has no verified search endpoint.
 */
export function buildProductSearchUrl(productId: string, affiliateUrl: string | null | undefined, query: string): string | null {
  const template = TEMPLATES[productId];
  const term = query.trim();
  if (!template || !term || !affiliateUrl) return null;

  const searchUrl = template.replace("{q}", encodeURIComponent(term));
  const family = deeplinkFamily(affiliateUrl);

  try {
    switch (family) {
      case "amazon": {
        // The template already carries the tag; nothing to wrap.
        const url = new URL(searchUrl);
        if (!url.searchParams.has("tag")) url.searchParams.set("tag", AMAZON_TAG);
        return url.toString();
      }
      case "hasoffers": {
        const url = new URL(affiliateUrl);
        url.searchParams.set("url", searchUrl);
        return url.toString();
      }
      case "admitad": {
        const url = new URL(affiliateUrl);
        url.searchParams.set("ulp", searchUrl);
        if (!url.searchParams.has("subid")) url.searchParams.set("subid", ADMITAD_SUBID);
        return url.toString();
      }
      case "direct": {
        const source = new URL(affiliateUrl);
        const target = new URL(searchUrl);
        // Same site only. If the merchant behind the tracking link is not the
        // one the template points at, the affiliate parameters would be handed
        // to a domain that has never heard of them and the click would go
        // untracked — a sale the client does not get paid for.
        if (source.host.replace(/^www\./, "") !== target.host.replace(/^www\./, "")) return null;
        for (const param of TRACKING_PARAMS) {
          const value = source.searchParams.get(param);
          if (value && !target.searchParams.has(param)) target.searchParams.set(param, value);
        }
        return target.toString();
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}
