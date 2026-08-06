/**
 * Admitad publisher API.
 *
 * Two things about this network shape the code below, both verified against
 * the live account rather than assumed:
 *
 *  - There is no product-search endpoint for publishers. The API exposes
 *    advertisers ("campaigns"), coupons, banners and a deeplink generator;
 *    product data is only available as per-advertiser feed files that refresh
 *    every six hours. So the catalog is built from campaigns, and the buy link
 *    for each is produced by the deeplink generator.
 *  - Only advertisers the publisher has been APPROVED for can be used. The
 *    live account is connected to 21 of them, which is what gets imported.
 */

const API = "https://api.admitad.com";

/** Scopes the account actually grants; requesting more fails the whole call. */
const SCOPES = [
  "advcampaigns",
  "advcampaigns_for_website",
  "coupons",
  "coupons_for_website",
  "deeplink_generator",
  "websites",
  "public_data",
].join(" ");

export type AdmitadCampaign = {
  id: number;
  name: string;
  siteUrl: string;
  description: string;
  regions: string[];
  categories: string[];
  /** Present when the advertiser publishes a product feed. */
  productsXmlLink?: string;
};

export type AdmitadCoupon = {
  campaignId: number;
  name: string;
  promocode?: string;
  endsAt?: string;
};

type TokenResponse = { access_token: string; expires_in: number };

let cachedToken: { value: string; expiresAt: number } | null = null;

export function isAdmitadConfigured(): boolean {
  return Boolean(process.env.ADMITAD_API_KEY && process.env.ADMITAD_HEADER);
}

/**
 * A bearer token, cached until shortly before it expires.
 *
 * Admitad issues week-long tokens. Fetching one per request would add a round
 * trip to every catalog refresh for no reason, and the network rate-limits
 * token issuance far more tightly than ordinary calls.
 */
async function getToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;

  const clientId = process.env.ADMITAD_API_KEY?.trim();
  const basic = process.env.ADMITAD_HEADER?.trim();
  if (!clientId || !basic) throw new Error("Admitad credentials are not configured");

  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: clientId,
    scope: SCOPES,
  });

  const res = await fetch(`${API}/token/`, {
    method: "POST",
    headers: {
      Authorization: `Basic ${basic}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`Admitad token request failed (${res.status}): ${await res.text()}`);
  }
  const json = (await res.json()) as TokenResponse;
  cachedToken = {
    value: json.access_token,
    // Renew a minute early so a token cannot expire mid-request.
    expiresAt: Date.now() + Math.max(60, json.expires_in - 60) * 1000,
  };
  return cachedToken.value;
}

async function apiGet<T>(path: string): Promise<T> {
  const token = await getToken();
  const res = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) {
    // Token rejected — drop it so the next call mints a fresh one.
    cachedToken = null;
  }
  if (!res.ok) {
    throw new Error(`Admitad GET ${path} failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
  return (await res.json()) as T;
}

let cachedWebsiteId: number | null = null;

/**
 * The publisher's ad space id, needed by every per-website endpoint.
 *
 * Discovered rather than configured: the account holds exactly one ad space
 * (askraghadai.com), and hard-coding an id that lives in someone else's
 * account is the kind of thing that breaks silently when they recreate it.
 * ADMITAD_WEBSITE_ID still overrides, for the case where a second space is
 * added later.
 */
export async function getWebsiteId(): Promise<number> {
  const configured = process.env.ADMITAD_WEBSITE_ID?.trim();
  if (configured) return Number(configured);
  if (cachedWebsiteId) return cachedWebsiteId;

  const data = await apiGet<{ results: { id: number; site_url: string; status: string }[] }>(
    "/websites/?limit=20",
  );
  const active = data.results.find((w) => w.status === "active") ?? data.results[0];
  if (!active) throw new Error("Admitad account has no ad space");
  cachedWebsiteId = active.id;
  return active.id;
}

type RawCampaign = {
  id: number;
  name: string;
  site_url: string;
  description?: string;
  regions?: { region: string }[];
  categories?: { name: string }[];
  products_xml_link?: string;
};

/** Advertisers this publisher is approved for — the only ones that can be sold. */
export async function listConnectedCampaigns(): Promise<AdmitadCampaign[]> {
  const websiteId = await getWebsiteId();
  const out: AdmitadCampaign[] = [];
  // The endpoint pages at 50; the account has 21 today but that will grow.
  for (let offset = 0; offset < 500; offset += 50) {
    const data = await apiGet<{ results: RawCampaign[]; _meta: { count: number } }>(
      // language=en: without it the network answers with Russian category
      // names ("Одежда, обувь, аксессуары"), which would be imported as the
      // partner's category text and match nothing a shopper ever types.
      `/advcampaigns/website/${websiteId}/?connection_status=active&language=en&limit=50&offset=${offset}`,
    );
    out.push(
      ...data.results.map((c) => ({
        id: c.id,
        name: c.name,
        siteUrl: c.site_url,
        description: (c.description ?? "").replace(/\s+/g, " ").trim(),
        regions: (c.regions ?? []).map((r) => r.region),
        categories: (c.categories ?? []).map((r) => r.name),
        productsXmlLink: c.products_xml_link || undefined,
      })),
    );
    if (out.length >= data._meta.count) break;
  }
  return out;
}

/**
 * Live coupons for the ad space.
 *
 * These are what fill the Discount_Code the shopper sees. The sheet carries a
 * code on only a handful of rows; the network publishes 150+ and keeps their
 * expiry dates current, so codes stop being stale hand-maintained text.
 */
export async function listCoupons(): Promise<AdmitadCoupon[]> {
  const websiteId = await getWebsiteId();
  const out: AdmitadCoupon[] = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const data = await apiGet<{
      results: { campaign: { id: number }; name: string; promocode?: string; date_end?: string }[];
      _meta: { count: number };
    }>(`/coupons/website/${websiteId}/?language=en&limit=100&offset=${offset}`);
    out.push(
      ...data.results.map((c) => ({
        campaignId: c.campaign?.id,
        name: c.name,
        promocode: c.promocode || undefined,
        endsAt: c.date_end || undefined,
      })),
    );
    if (out.length >= data._meta.count) break;
  }
  return out.filter((c) => Boolean(c.campaignId));
}

/**
 * Turns an advertiser's own URL into a tracked affiliate link.
 *
 * This is what makes "every suggestion carries its real link" true for
 * API-sourced partners: the link is minted by the network against this
 * publisher's ad space, so the commission is attributed and the destination is
 * the advertiser's real site rather than a guess.
 */
export async function generateDeeplink(
  campaignId: number,
  targetUrl: string,
  subId = "raghad",
): Promise<string | null> {
  try {
    const websiteId = await getWebsiteId();
    const params = new URLSearchParams({ ulp: targetUrl, subid: subId });
    const data = await apiGet<{ link: string }[] | { link: string }>(
      `/deeplink/${websiteId}/advcampaign/${campaignId}/?${params.toString()}`,
    );
    const link = Array.isArray(data) ? data[0]?.link : data?.link;
    return link ?? null;
  } catch (error) {
    console.warn("[admitad] deeplink failed", campaignId, (error as Error).message);
    return null;
  }
}
