/**
 * Retires the duplicate partner rows the first scheduled affiliate import
 * created.
 *
 * upsertPartners matched existing rows on (source, externalId) only. Rows that
 * came from the client's sheet have no external id, so a partner he already
 * listed — Puma, Cobone, Rove Hotels, Sun & Sand Sports — was invisible to the
 * import and got created a second time under the network's own source. The
 * result was 31 pairs of the same store with two different affiliate links,
 * either of which could win a search.
 *
 * The cause is fixed in ingest.ts; this clears what it already wrote.
 *
 * The sheet row always survives: it carries the client's subcategory, his
 * keywords and the link he negotiated, none of which the network copy has.
 * The network copy is deactivated rather than deleted, so nothing is lost if
 * one of them turns out to have been the better link.
 *
 * Rows duplicated WITHIN the sheet are only reported. Those are the client's
 * own data and his call — the assistant already collapses them to one card,
 * but which of the two wins is arbitrary, so a stale link can beat a live one.
 *
 * Run with --apply to write; without it, it only prints what it would do.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");

/**
 * Deliberately the same key dedupeByStore uses in products/store.ts, spaces
 * and punctuation removed and all.
 *
 * The point of this script is to retire rows that retrieval already treats as
 * one store, so it has to group them exactly the way retrieval does. A looser
 * key here would leave "Bloomingdale's" and "Bloomingdales" on the books as
 * two partners while every search silently collapsed them to one.
 */
import { partnerIdentityKey as storeKey } from "../src/lib/products/identity";

async function main() {
  const rows = await prisma.product.findMany({
    where: { active: true },
    select: { id: true, nameEn: true, source: true, subcategory: true, affiliateUrl: true, discountCode: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = storeKey(row.nameEn);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }

  const toDeactivate: { id: string; name: string; source: string; keptSource: string }[] = [];
  const sheetOwn: string[] = [];

  for (const group of groups.values()) {
    if (group.length < 2) continue;

    const sheetRows = group.filter((r) => r.source === "sheet");
    const networkRows = group.filter((r) => r.source !== "sheet");

    if (sheetRows.length > 0 && networkRows.length > 0) {
      for (const row of networkRows) {
        toDeactivate.push({ id: row.id, name: row.nameEn, source: row.source, keptSource: "sheet" });
      }
    }

    // Two rows from the same network: keep the oldest, since its id is the one
    // the embedding index and any stored conversation already point at.
    if (sheetRows.length === 0 && networkRows.length > 1) {
      for (const row of networkRows.slice(1)) {
        toDeactivate.push({ id: row.id, name: row.nameEn, source: row.source, keptSource: networkRows[0].source });
      }
    }

    if (sheetRows.length > 1) {
      sheetOwn.push(`${sheetRows[0].nameEn} ×${sheetRows.length} — subcategories: ${sheetRows.map((r) => r.subcategory ?? "(blank)").join(" | ")}`);
    }
  }

  console.log(`active rows: ${rows.length}`);
  console.log(`\nnetwork duplicates of a sheet partner: ${toDeactivate.length}`);
  for (const row of toDeactivate) console.log(`  ${row.name}  [${row.source}] → deactivate, keeping the ${row.keptSource} row`);

  console.log(`\nduplicated inside the client's own sheet: ${sheetOwn.length} (reported only, not touched)`);
  for (const line of sheetOwn) console.log(`  ${line}`);

  if (!APPLY) {
    console.log("\nDry run. Re-run with --apply to deactivate the network duplicates.");
    await prisma.$disconnect();
    return;
  }

  if (toDeactivate.length > 0) {
    await prisma.product.updateMany({
      where: { id: { in: toDeactivate.map((r) => r.id) } },
      data: { active: false },
    });
  }
  console.log(`\ndeactivated ${toDeactivate.length} duplicate network rows`);
  await prisma.$disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
