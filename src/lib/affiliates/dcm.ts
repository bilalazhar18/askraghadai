/**
 * DCMnetwork — a MENA affiliate network running on HasOffers/TUNE.
 *
 * The client supplied an API key and a network id ("dcm") with no
 * documentation. That pair is the HasOffers signature, and probing confirmed
 * it: https://dcm.api.hasoffers.com/Apiv3/json answers with the affiliate's
 * approved offers. Verified against the live key, which returns 78 offers.
 *
 * HasOffers returns its payload as an object keyed by id rather than an array,
 * and reports application errors inside a 200 response, so both are handled
 * explicitly below.
 */

export type DcmOffer = {
  id: string;
  name: string;
  description: string;
  previewUrl: string;
  trackingUrl?: string;
  countries: string[];
};

export function isDcmConfigured(): boolean {
  return Boolean(process.env.DCMNETWORK_API_KEY && process.env.DCMNETWORK_NETWORK_ID);
}

function baseUrl(): string {
  const network = process.env.DCMNETWORK_NETWORK_ID?.trim() || "dcm";
  return `https://${network}.api.hasoffers.com/Apiv3/json`;
}

type HasOffersResponse<T> = {
  response: {
    status: number;
    httpStatus: number;
    errorMessage?: string;
    data: { data?: Record<string, T>; page?: number; pageCount?: number } | Record<string, T>;
  };
};

async function call<T>(target: string, method: string, extra: Record<string, string> = {}): Promise<T[]> {
  const apiKey = process.env.DCMNETWORK_API_KEY?.trim();
  const network = process.env.DCMNETWORK_NETWORK_ID?.trim() || "dcm";
  if (!apiKey) throw new Error("DCMnetwork API key is not configured");

  const params = new URLSearchParams({
    NetworkId: network,
    api_key: apiKey,
    Target: target,
    Method: method,
    ...extra,
  });

  const res = await fetch(`${baseUrl()}?${params.toString()}`);
  if (!res.ok) throw new Error(`DCMnetwork ${target}.${method} failed (${res.status})`);

  const json = (await res.json()) as HasOffersResponse<T>;
  // HasOffers signals failure with status 0 inside an HTTP 200.
  if (json.response?.status !== 1) {
    throw new Error(`DCMnetwork ${target}.${method}: ${json.response?.errorMessage ?? "unknown error"}`);
  }

  const payload = json.response.data as { data?: Record<string, T> } & Record<string, T>;
  const rows = payload?.data ?? payload;
  return Object.values(rows ?? {});
}

type RawOffer = {
  Offer?: {
    id: string;
    name: string;
    description?: string;
    preview_url?: string;
    status?: string;
  };
  Country?: Record<string, { code?: string }>;
};

/**
 * Offers this affiliate is approved to run.
 *
 * Only active ones are returned: an offer that has been paused still comes
 * back from the API, and recommending a store whose programme has stopped
 * means a dead buy button.
 */
export async function listOffers(): Promise<DcmOffer[]> {
  const rows = await call<RawOffer>("Affiliate_Offer", "findAll", {
    limit: "500",
    "contain[]": "Country",
  });

  return rows
    .map((row) => {
      const offer = row.Offer;
      if (!offer) return null;
      if (offer.status && offer.status !== "active") return null;
      return {
        id: String(offer.id),
        name: offer.name,
        description: (offer.description ?? "")
          .replace(/<[^>]*>/g, " ")
          .replace(/\s+/g, " ")
          .trim(),
        previewUrl: offer.preview_url ?? "",
        countries: Object.values(row.Country ?? {})
          .map((c) => c?.code ?? "")
          .filter(Boolean),
      } satisfies DcmOffer;
    })
    .filter((o): o is DcmOffer => Boolean(o));
}

/**
 * The affiliate's tracking link for one offer.
 *
 * Generated per offer rather than derived from a template: HasOffers builds
 * the URL from the network's own tracking domain, which is not something to
 * guess at when a wrong link means an untracked (unpaid) sale.
 */
export async function getTrackingLink(offerId: string): Promise<string | null> {
  const apiKey = process.env.DCMNETWORK_API_KEY?.trim();
  const network = process.env.DCMNETWORK_NETWORK_ID?.trim() || "dcm";
  if (!apiKey) return null;

  // Read directly rather than through call(): this method returns the link as
  // a flat object ({click_url: "..."}) instead of the id-keyed collection every
  // other method returns, so the shared unwrapping turns it into a list of
  // characters.
  try {
    const params = new URLSearchParams({
      NetworkId: network,
      api_key: apiKey,
      Target: "Affiliate_Offer",
      Method: "generateTrackingLink",
      offer_id: offerId,
    });
    const res = await fetch(`${baseUrl()}?${params.toString()}`);
    if (!res.ok) return null;
    const json = (await res.json()) as {
      response?: { status?: number; data?: { click_url?: string } };
    };
    if (json.response?.status !== 1) return null;
    return json.response.data?.click_url ?? null;
  } catch (error) {
    console.warn("[dcm] tracking link failed", offerId, (error as Error).message);
    return null;
  }
}
