import type { Product } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";

/**
 * In-process cache of the shoppable catalog.
 *
 * One chat message can call find_products up to six times, and each call used
 * to run its own `findMany` over the whole catalog — twice when the category
 * guess came back empty and the search retried across all categories. That is
 * up to a dozen full-table round trips to Neon for a single reply, on a
 * catalog of roughly a hundred rows that only changes when an admin presses
 * Sync.
 *
 * The client asked for a caching layer in front of Google Sheets; the sheet is
 * already only read during that manual sync, so the cache that actually buys
 * anything sits here, in front of the database.
 */

// Two minutes rather than five: the client edits the sheet and expects the
// site to follow. Refreshing is one indexed query against a ~100 row table,
// so the cost of the shorter window is negligible next to how stale the
// catalog is allowed to look.
const CATALOG_TTL_MS = 2 * 60 * 1000;

type CacheEntry = { products: Product[]; expiresAt: number };

let cache: CacheEntry | null = null;
let inflight: Promise<Product[]> | null = null;

/**
 * Every active partner with a usable buy link, newest first.
 *
 * Filtering happens here rather than per query so the cached array is the
 * exact pool every search ranks over — a row without a working affiliate link
 * can never be recommended, which is what makes "every suggestion carries its
 * real link" true by construction rather than by convention.
 */
export async function getShoppableCatalog(): Promise<Product[]> {
  if (cache && cache.expiresAt > Date.now()) return cache.products;

  // Whenever the catalog is being refreshed anyway, pull the sheet in the
  // background. It runs on its own throttle and never delays this call, but it
  // means a store added, edited or deleted in the sheet reaches the site
  // within minutes rather than surviving until someone presses Sync. Imported
  // lazily to keep the Google client out of the module graph of callers that
  // never touch the sheet.
  void import("@/lib/sheets/reconcile")
    .then((m) => m.syncSheetInBackground())
    .catch(() => {
      /* sheet integration unavailable — the database stays authoritative */
    });

  // The affiliate networks import themselves on the same principle, on a much
  // longer clock: joining a programme should be the whole job, with nobody
  // running a script afterwards. Its own throttle decides whether this call
  // does anything at all.
  void import("@/lib/affiliates/auto-ingest")
    .then((m) => m.ingestNetworksInBackground())
    .catch(() => {
      /* networks unavailable — the imported partners already stored stand */
    });

  // Concurrent chat requests on a cold cache would otherwise each issue the
  // same query; the first one loads and the rest await it.
  if (!inflight) {
    inflight = (async () => {
      try {
        const [products, suppressedSheetRows] = await Promise.all([
          prisma.product.findMany({
            where: {
              active: true,
              AND: [{ affiliateUrl: { not: null } }, { NOT: { affiliateUrl: "" } }],
            },
            orderBy: { updatedAt: "desc" },
          }),
          // Stores the client has switched OFF in the sheet. Needed here
          // because an API import may still be offering the same store.
          prisma.product.findMany({
            where: { source: "sheet", active: false },
            select: { nameEn: true },
          }),
        ]);

        cache = {
          products: applySheetOverride(products, suppressedSheetRows.map((r) => r.nameEn)),
          expiresAt: Date.now() + CATALOG_TTL_MS,
        };
        return cache.products;
      } finally {
        inflight = null;
      }
    })();
  }

  return inflight;
}

/** Comparable form of a store name, so "Agoda Hotels" and "agoda hotels" are one store. */
function storeKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The hybrid override the client called the critical requirement: whatever is
 * in their sheet wins, absolutely.
 *
 * Two sources feed this catalog — the sheet they maintain by hand, and the
 * affiliate networks imported automatically — and they overlap. Agoda arrives
 * from DCMnetwork and is also typed into the sheet; without a rule, both
 * appear and the shopper sees the same store twice with two different links,
 * only one of which the client chose.
 *
 * The rule, in full:
 *  - Same store in both -> the sheet's row is kept and the API's is dropped,
 *    so the client's own link, description and code are what ship.
 *  - Store only in the sheet, or only in an API -> kept as-is.
 *  - Store switched OFF in the sheet -> hidden even if an API still offers it.
 *    Deactivating a partner has to mean it disappears, or "off" means nothing.
 *
 * Applied once here rather than at each query, so every consumer of the
 * catalog — search, ranking, embeddings, the admin views — sees the same
 * resolved list and no caller can forget the rule.
 */
export function applySheetOverride(products: Product[], suppressedSheetNames: string[]): Product[] {
  const suppressed = new Set(suppressedSheetNames.map(storeKey));
  const sheetKeys = new Set(
    products.filter((p) => p.source === "sheet").map((p) => storeKey(p.nameEn)),
  );

  return products.filter((p) => {
    if (p.source === "sheet") return true;
    const key = storeKey(p.nameEn);
    if (suppressed.has(key)) return false; // switched off by hand
    if (sheetKeys.has(key)) return false; // the sheet's own row wins
    return true;
  });
}

/**
 * Dropped after a sheet sync or an admin edit, so a change the client just
 * made is live on the next message instead of up to five minutes later.
 */
export function invalidateCatalogCache(): void {
  cache = null;
  // Cached answers name specific stores. If the catalog just changed, one of
  // them may have been switched off or relinked, so they stop being safe to
  // replay at the same moment the catalog does.
  void import("@/lib/chat/response-cache")
    .then((m) => m.invalidateResponseCache())
    .catch(() => {
      /* cache module unavailable — nothing to clear */
    });
}

export function getCatalogCacheStatus() {
  return {
    cached: Boolean(cache && cache.expiresAt > Date.now()),
    size: cache?.products.length ?? 0,
    expiresInMs: cache ? Math.max(0, cache.expiresAt - Date.now()) : 0,
  };
}
