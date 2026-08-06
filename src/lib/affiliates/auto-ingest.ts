import { prisma } from "@/lib/db/prisma";

/**
 * Keeps the affiliate networks importing themselves.
 *
 * The Google Sheet already syncs on its own, but Admitad and DCMnetwork only
 * moved when someone ran scripts/ingest-affiliates.ts by hand — so a partner
 * the site owner joined sat invisible until they thought to ask. The point of
 * connecting the networks by API is that joining a programme is the whole job.
 *
 * Modelled on the sheet's background sync, with one difference that matters:
 * an import is far heavier than a sheet read (two networks' worth of API
 * calls, and embeddings for anything new), so the schedule is hours rather
 * than minutes and the last-run time is persisted. Holding it in memory alone
 * would restart the clock on every deploy and every cold start, which on a
 * platform that recycles processes is close to running it constantly.
 */

/** Networks change on the scale of days; six hours is already generous. */
const INGEST_INTERVAL_MS = 6 * 60 * 60 * 1000;

const LAST_RUN_KEY = "affiliateIngestAt";

let inflight: Promise<void> | null = null;
/** Mirrors the stored timestamp so the common case costs no query at all. */
let lastRunAt = 0;

async function readLastRun(): Promise<number> {
  if (lastRunAt > 0) return lastRunAt;
  const row = await prisma.siteSetting.findUnique({ where: { key: LAST_RUN_KEY } });
  lastRunAt = row ? Number(row.value) || 0 : 0;
  return lastRunAt;
}

async function writeLastRun(at: number): Promise<void> {
  lastRunAt = at;
  await prisma.siteSetting.upsert({
    where: { key: LAST_RUN_KEY },
    create: { key: LAST_RUN_KEY, value: String(at) },
    update: { value: String(at) },
  });
}

/**
 * Fire-and-forget network import: throttled, never throws, never delays the
 * caller.
 *
 * The catalog refresh starts this and carries on with the data it already
 * has. Whatever the import changes appears on a later refresh — hours after
 * the owner joins a programme rather than never.
 */
export function ingestNetworksInBackground(): void {
  if (inflight) return;
  // Cheap in-memory gate first, so a busy site is not querying settings on
  // every catalog refresh just to be told "not yet".
  if (lastRunAt > 0 && Date.now() - lastRunAt < INGEST_INTERVAL_MS) return;

  inflight = (async () => {
    const previous = await readLastRun();
    if (previous > 0 && Date.now() - previous < INGEST_INTERVAL_MS) return;

    // Claimed before the work starts, not after. An import takes a while, and
    // a second process arriving mid-run would otherwise see a stale timestamp
    // and start its own — two concurrent writers over the same rows.
    await writeLastRun(Date.now());

    // Imported here rather than at module scope: ingest.ts reaches the catalog
    // cache, which is what calls this, and a static cycle between them would
    // leave one half-initialised at first use.
    const { ingestAllNetworks } = await import("./ingest");
    const results = await ingestAllNetworks();

    const created = results.reduce((sum, r) => sum + r.created, 0);
    const updated = results.reduce((sum, r) => sum + r.updated, 0);
    const deactivated = results.reduce((sum, r) => sum + r.deactivated, 0);
    if (created > 0 || updated > 0 || deactivated > 0) {
      console.log(
        `[affiliates] auto-import: +${created} new, ~${updated} changed, -${deactivated} ended`,
      );
    }
  })()
    .catch((error) => {
      // A network being down must not break chat. The catalog already in the
      // database is the last known good state, and the next refresh retries.
      console.error("[affiliates] background import failed", error);
    })
    .finally(() => {
      inflight = null;
    });
}

/** Lets the admin panel report when the networks last imported themselves. */
export async function getLastNetworkIngestAt(): Promise<Date | null> {
  const at = await readLastRun();
  return at > 0 ? new Date(at) : null;
}
