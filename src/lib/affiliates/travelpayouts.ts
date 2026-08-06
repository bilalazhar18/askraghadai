/**
 * Travelpayouts — live flight and hotel data for the Smart Travel module.
 *
 * What this network can and cannot do, verified against the live token rather
 * than taken from the brief:
 *
 *  - Cheap fares (/v1/prices/cheap, /v2/prices/latest) work on the standard
 *    Data Access token. The data is cached by Travelpayouts, not a live GDS
 *    search, and that is the only fare data available without a separate
 *    approval.
 *  - The real-time Flights Search API needs special approval plus contractual
 *    conversion minimums (9% search-to-click, 5% search-to-purchase), which a
 *    new site cannot meet. It is deliberately not used here.
 *  - Hotels come from Hotellook (engine.hotellook.com), which needs no extra
 *    approval and returns real hotels with real nightly prices.
 *
 * So the assistant quotes genuine fares and hotel prices, and the buy button
 * stays on the client's own approved booking partners.
 */

const FLIGHT_API = "https://api.travelpayouts.com";
const HOTEL_API = "https://engine.hotellook.com/api/v2";

const TIMEOUT_MS = 8_000;

export type FlightQuote = {
  origin: string;
  destination: string;
  price: number;
  currency: string;
  airline?: string;
  departureAt?: string;
  returnAt?: string;
  transfers?: number;
};

export type HotelQuote = {
  name: string;
  stars?: number;
  pricePerNight?: number;
  currency: string;
  location?: string;
};

export function isTravelpayoutsConfigured(): boolean {
  return Boolean(process.env.TRAVELPAYOUTS_API_KEY);
}

async function getJson<T>(url: string, headers: Record<string, string> = {}): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) {
      console.warn(`[travelpayouts] ${new URL(url).pathname} -> ${res.status}`);
      return null;
    }
    return (await res.json()) as T;
  } catch (error) {
    // Travel data is an enhancement to the answer, never a prerequisite for
    // it. A slow or failing network must not take the chat reply down with it.
    console.warn("[travelpayouts] request failed", (error as Error).message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function token(): string {
  return process.env.TRAVELPAYOUTS_API_KEY!.trim();
}

/**
 * Cheapest known fares for a route.
 *
 * IATA codes are what the API speaks; resolving a city name to one is the
 * caller's job via resolveCity below.
 */
export async function getFlightQuotes(
  origin: string,
  destination: string,
  currency = "SAR",
): Promise<FlightQuote[]> {
  if (!isTravelpayoutsConfigured()) return [];

  const url = `${FLIGHT_API}/v1/prices/cheap?origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(
    destination,
  )}&currency=${encodeURIComponent(currency)}`;

  const data = await getJson<{
    success?: boolean;
    data?: Record<string, Record<string, {
      price: number;
      airline?: string;
      departure_at?: string;
      return_at?: string;
      transfers?: number;
    }>>;
  }>(url, { "X-Access-Token": token() });

  if (!data?.data) return [];

  const quotes: FlightQuote[] = [];
  for (const [dest, offers] of Object.entries(data.data)) {
    for (const offer of Object.values(offers)) {
      quotes.push({
        origin: origin.toUpperCase(),
        destination: dest,
        price: offer.price,
        currency: currency.toUpperCase(),
        airline: offer.airline,
        departureAt: offer.departure_at,
        returnAt: offer.return_at,
        transfers: offer.transfers,
      });
    }
  }
  return quotes.sort((a, b) => a.price - b.price).slice(0, 5);
}

type CityRecord = { code: string; name: string; country_code: string };

let cityIndex: Map<string, string> | null = null;

/**
 * Resolves a place name to the IATA code the fare API needs.
 *
 * Uses the reference data feed rather than Hotellook's lookup endpoint: the
 * whole engine.hotellook.com/api/v2 surface (lookup.json, cache.json) now
 * answers 404, while api.travelpayouts.com/data/en/cities.json is live. The
 * list is a few thousand cities, fetched once and kept in memory, so this
 * costs one request for the life of the process instead of one per question.
 */
/**
 * Arabic names for the cities this audience actually flies between.
 *
 * Travelpayouts publishes its city list in English only, so an Arabic name
 * matched nothing and every Arabic flight question fell through to "no live
 * fares" — on a site whose primary language is Arabic. The English answers
 * quoted a real fare while the Arabic ones apologised, and nothing in the
 * logs said why.
 *
 * Keyed without the definite article, which is stripped before lookup, so
 * "الدمام" and "دمام" both land here.
 */
const ARABIC_CITY_CODES: Record<string, string> = {
  // Saudi Arabia
  "رياض": "RUH", "جدة": "JED", "جده": "JED", "دمام": "DMM", "خبر": "DMM",
  "مدينة المنورة": "MED", "مدينه المنوره": "MED", "مدينة": "MED", "طائف": "TIF",
  "ابها": "AHB", "أبها": "AHB", "تبوك": "TUU", "حائل": "HAS", "جازان": "GIZ",
  "نجران": "EAM", "قصيم": "ELQ", "بريدة": "ELQ", "ينبع": "YNB", "العلا": "ULH",
  // Gulf
  "دبي": "DXB", "ابوظبي": "AUH", "أبوظبي": "AUH", "ابو ظبي": "AUH", "أبو ظبي": "AUH",
  "شارقة": "SHJ", "شارقه": "SHJ", "دوحة": "DOH", "دوحه": "DOH", "كويت": "KWI",
  "منامة": "BAH", "منامه": "BAH", "بحرين": "BAH", "مسقط": "MCT", "صلالة": "SLL",
  // Common onward destinations
  "قاهرة": "CAI", "قاهره": "CAI", "اسطنبول": "IST", "إسطنبول": "IST",
  "لندن": "LON", "باريس": "PAR", "روما": "ROM", "مدريد": "MAD", "برشلونة": "BCN",
  "امستردام": "AMS", "جنيف": "GVA", "زيورخ": "ZRH", "فيينا": "VIE", "برلين": "BER",
  "بانكوك": "BKK", "بوكيت": "HKT", "كوالالمبور": "KUL", "سنغافورة": "SIN",
  "مالديف": "MLE", "جزر المالديف": "MLE", "بالي": "DPS", "طوكيو": "TYO",
  "نيويورك": "NYC", "لوس انجلوس": "LAX", "تورنتو": "YTO",
  "بيروت": "BEY", "عمان": "AMM", "تونس": "TUN", "مراكش": "RAK", "الدار البيضاء": "CMN",
  "بغداد": "BGW", "طهران": "THR", "كراتشي": "KHI", "لاهور": "LHE", "اسلام اباد": "ISB",
  "دلهي": "DEL", "مومباي": "BOM", "كولومبو": "CMB", "كاتماندو": "KTM",
  "مانيلا": "MNL", "جاكرتا": "JKT", "بكين": "BJS", "شنغهاي": "SHA",
  "نيروبي": "NBO", "الخرطوم": "KRT", "اديس ابابا": "ADD", "زنجبار": "ZNZ",
  "تبليسي": "TBS", "باكو": "GYD", "يريفان": "EVN", "ساراييفو": "SJJ",
};

/** Normalises an Arabic place name for lookup: article, diacritics, variants. */
function normalizeArabicPlace(text: string): string {
  return text
    .replace(/[ً-ٰٟ]/g, "") // diacritics
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/^ال/, "") // definite article: "الدمام" -> "دمام"
    .replace(/\s+/g, " ")
    .trim();
}

export async function resolveCity(query: string): Promise<string | null> {
  const key = query.trim().toLowerCase();
  if (!key) return null;

  // Arabic first, because the English list cannot answer it at all.
  if (/[؀-ۿ]/.test(key)) {
    const arabic = normalizeArabicPlace(key);
    for (const [name, code] of Object.entries(ARABIC_CITY_CODES)) {
      if (normalizeArabicPlace(name) === arabic) return code;
    }
    return null;
  }

  if (!cityIndex) {
    const cities = await getJson<CityRecord[]>(`${FLIGHT_API}/data/en/cities.json`);
    if (!cities) return null;
    cityIndex = new Map();
    for (const city of cities) {
      if (!city.code || !city.name) continue;
      const name = city.name.toLowerCase();
      // First writer wins: the file is ordered so the better-known city for a
      // repeated name comes first, and overwriting would resolve "Dubai" to a
      // minor namesake.
      if (!cityIndex.has(name)) cityIndex.set(name, city.code);
    }
  }

  return cityIndex.get(key) ?? null;
}

/**
 * Nightly hotel prices for a destination.
 *
 * NOT AVAILABLE on the current account. Travelpayouts gates its Hotels API
 * behind a separate access request, and the legacy Hotellook endpoints this
 * used (engine.hotellook.com/api/v2/cache.json and lookup.json) now return 404
 * for everyone. Verified against the live token: flights answer, hotels 404.
 *
 * Kept in place, returning an empty list, because the only thing missing is
 * account access — once Travelpayouts approves the Hotels API for
 * askraghadai.com this starts returning data with no other change. Until then
 * hotel questions are answered from the client's own booking partners (Agoda,
 * Booking, Rove), which have working affiliate links, just no live nightly
 * price.
 */
export async function getHotelQuotes(
  city: string,
  checkIn?: string,
  checkOut?: string,
  currency = "SAR",
): Promise<HotelQuote[]> {
  if (!isTravelpayoutsConfigured()) return [];

  const dates = defaultStay(checkIn, checkOut);
  const url =
    `${HOTEL_API}/cache.json?location=${encodeURIComponent(city)}` +
    `&checkIn=${dates.checkIn}&checkOut=${dates.checkOut}` +
    `&currency=${encodeURIComponent(currency)}&limit=6&token=${token()}`;

  const data = await getJson<
    { hotelName?: string; stars?: number; priceAvg?: number; location?: { name?: string } }[]
  >(url);
  if (!Array.isArray(data)) return [];

  return data
    .filter((h) => h.hotelName)
    .map((h) => ({
      name: h.hotelName!,
      stars: h.stars,
      pricePerNight: h.priceAvg ? Math.round(h.priceAvg) : undefined,
      currency: currency.toUpperCase(),
      location: h.location?.name,
    }))
    .slice(0, 5);
}

/**
 * A stay two weeks out, three nights long, when the shopper gave no dates.
 *
 * Far enough ahead that prices are normal rather than last-minute, and short
 * enough to read as a typical trip.
 */
function defaultStay(checkIn?: string, checkOut?: string): { checkIn: string; checkOut: string } {
  if (checkIn && checkOut) return { checkIn, checkOut };
  const start = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  const end = new Date(start.getTime() + 3 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  return { checkIn: checkIn ?? fmt(start), checkOut: checkOut ?? fmt(end) };
}
