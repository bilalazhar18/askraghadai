import { prisma } from "@/lib/db/prisma";
import { getSheetsClient, getSheetId, PRODUCT_SHEET_RANGE, PRODUCT_SHEET_HEADER_RANGE } from "./client";
import { invalidateCatalogCache } from "@/lib/products/catalog-cache";

/**
 * Keeps deletions in the sheet from lingering in search results.
 *
 * A full pull re-reads and re-writes every row, refreshes embeddings, and can
 * write DB_IDs back into the sheet — far too heavy to run on its own every few
 * minutes. But the client's requirement is narrow: a store they delete should
 * stop being recommended without waiting for someone to press Sync.
 *
 * So this does only that. It reads the sheet's identifier column, compares it
 * with the products currently switched on, and switches off anything the sheet
 * no longer lists. No writes back to the sheet, no embedding calls, and no
 * changes to rows that are still present — a run that finds nothing missing
 * costs one read and touches no data.
 */

/** How stale the check may be before the next catalog refresh triggers it. */
const RECONCILE_INTERVAL_MS = 5 * 60 * 1000;

let lastRunAt = 0;
let inflight: Promise<number> | null = null;

function normalizeHeader(text: string): string {
  return String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export type ReconcileResult = { checked: number; deactivated: number; skipped?: string };

export async function reconcileDeletedRows(): Promise<ReconcileResult> {
  const sheets = getSheetsClient();
  const spreadsheetId = getSheetId();

  const [headerRes, bodyRes] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: PRODUCT_SHEET_HEADER_RANGE }),
    sheets.spreadsheets.values.get({ spreadsheetId, range: PRODUCT_SHEET_RANGE }),
  ]);

  const header = ((headerRes.data.values?.[0] ?? []) as string[]).map(normalizeHeader);
  const dbIdCol = header.findIndex((h) => h === "dbid" || h === "databaseid" || h === "recordid");
  if (dbIdCol === -1) {
    // Without the identifier column there is no way to tell a deleted row from
    // one that was simply never linked, and guessing would switch off the
    // whole catalog. Do nothing and say so.
    return { checked: 0, deactivated: 0, skipped: "no DB_ID column in sheet" };
  }

  const body = (bodyRes.data.values ?? []) as string[][];
  const liveIds = body.map((row) => String(row[dbIdCol] ?? "").trim()).filter(Boolean);

  // An empty read is far more likely to be a transient API failure than the
  // client deleting every row, and acting on it would empty the site.
  if (liveIds.length === 0) {
    return { checked: 0, deactivated: 0, skipped: "sheet returned no rows" };
  }

  const { count } = await prisma.product.updateMany({
    // Same scoping as the full sync: API-imported partners are not in the
    // sheet and must not be retired by its absence.
    where: { active: true, source: "sheet", id: { notIn: liveIds } },
    data: { active: false },
  });

  if (count > 0) {
    invalidateCatalogCache();
    console.log(`[sheets] ${count} product(s) removed from the sheet were switched off`);
  }

  return { checked: liveIds.length, deactivated: count };
}

/**
 * Fire-and-forget full sync for the request path: throttled, never throws, and
 * never delays the caller.
 *
 * Deletions alone are not what the site owner was promised — they expect a
 * store they ADD to the sheet, or a link they correct, to show up without
 * anyone opening the admin panel. So this runs the same pull the Sync button
 * runs: new rows are created, edited rows updated, removed rows switched off,
 * and only rows whose text actually changed are re-embedded. An unchanged
 * sheet therefore costs one read and no writes.
 *
 * The catalog refresh kicks this off and carries on with the data it already
 * has; whatever the sync changes appears on the following refresh, which is
 * minutes away rather than whenever someone remembers to press a button.
 */
export function syncSheetInBackground(): void {
  if (inflight) return;
  if (Date.now() - lastRunAt < RECONCILE_INTERVAL_MS) return;

  lastRunAt = Date.now();
  inflight = (async () => {
    // Imported here rather than at module scope: sync.ts pulls in the catalog
    // cache, which is what calls this, and a static cycle between the two
    // would leave one of them half-initialised at first use.
    const { pullProductsFromSheet } = await import("./sync");
    const result = await pullProductsFromSheet();
    if (result.created > 0 || result.deactivated > 0 || result.embedded > 0) {
      console.log(
        `[sheets] auto-sync: +${result.created} new, ~${result.updated} updated, -${result.deactivated} removed, ${result.embedded} re-indexed`,
      );
    }
    return result.created + result.deactivated;
  })()
    .catch((error) => {
      // A sheet that is unreachable must not break chat; the catalog in the
      // database is still the last known good state.
      console.error("[sheets] background sync failed", error);
      return 0;
    })
    .finally(() => {
      inflight = null;
    });
}
