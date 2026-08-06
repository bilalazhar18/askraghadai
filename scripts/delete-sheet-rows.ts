/**
 * Removes specific rows from the client's product sheet, by DB_ID.
 *
 * He asked for the dead links and duplicates to be cleared out properly rather
 * than hidden. Rows are addressed by their DB_ID rather than by name or
 * position, because two of the rows being removed are duplicates that share a
 * name with the row that is being KEPT — matching on name would be a coin flip
 * over which one goes.
 *
 * Deletions run bottom-up. Google renumbers every row below the one it removes,
 * so deleting top-down would silently take out the wrong rows after the first.
 *
 * Nothing here decides what is dead. That came from audit-catalog.ts, which
 * fetched all 157 links, and from a second by-hand pass over everything it
 * flagged — which is how 12go stayed: it was flagged as an expired offer, and
 * it is a working travel partner whose page merely contains that phrase.
 *
 * Run with --apply to write; without it, it only prints what it would remove.
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { getSheetsClient, getSheetId, PRODUCT_SHEET_RANGE, PRODUCT_SHEET_HEADER_RANGE, PRODUCT_SHEET_TAB } from "../src/lib/sheets/client";
import { buildColumnMap, parseRows } from "../src/lib/sheets/sync";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");

/**
 * The rows to remove, with the reason each one earned it.
 *
 * Deliberately explicit rather than re-derived from the audit at run time: this
 * deletes from the client's live catalogue, so what goes must be a list a
 * person approved, not whatever a fresh network check happens to return on the
 * day it runs.
 */
const TO_DELETE: { id: string; name: string; reason: string }[] = [
  { id: "cmrxoty0y0000uilgwqjnk0m7", name: "Sun & Sand Sports", reason: "tracking link fails repeatedly — offer retired" },
  { id: "cmrxoux8q002huilg027otwlx", name: "Event Tickets", reason: "tracking link fails repeatedly — gateway gone" },
  { id: "cmrtvytxh0014vvw0xang9ky5", name: "Noon (KSA)", reason: "duplicate of Noon KSA, identical link" },
  { id: "cmrtvyut70015vvw0yge3kwv1", name: "Noon (UAE)", reason: "duplicate of Noon UAE, identical link" },
  // Everything confirmed dead by reverify-dead.ts is added here at run time.
  ...loadConfirmedDead(),
];

/**
 * The rows a second, slower pass proved dead.
 *
 * Only rows whose source is the sheet, and only ones that failed all three
 * retries. The retry pass exists because a single timeout is not evidence:
 * 12go, Hawilin Kamilin and Shein were all flagged by the fast audit and all
 * three answered normally when asked again, so all three stay.
 */
function loadConfirmedDead(): { id: string; name: string; reason: string }[] {
  let rows: { id: string; name: string; source: string; verdict: string }[] = [];
  try {
    rows = JSON.parse(readFileSync("scripts/confirmed-dead.json", "utf8"));
  } catch {
    return [];
  }
  return rows
    .filter((r) => r.source === "sheet")
    .map((r) => ({ id: r.id, name: r.name, reason: `link dead on every retry (${r.verdict})` }));
}

/**
 * Rows that look like duplicates but are not, kept deliberately.
 *
 * The two "Perfumes" rows carry DIFFERENT affiliate links and both resolve, so
 * they are two different partners that happen to share a name. Deleting either
 * would throw away a working programme; the fix is a rename, which is the
 * client's call because it is his wording.
 */
const KEPT_ON_PURPOSE = [
  'Perfumes ×2 — different links, both live. Two partners sharing one name: rename rather than delete.',
];

async function main() {
  const sheets = getSheetsClient();
  const spreadsheetId = getSheetId();

  const [headerRes, bodyRes, meta] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: PRODUCT_SHEET_HEADER_RANGE }),
    sheets.spreadsheets.values.get({ spreadsheetId, range: PRODUCT_SHEET_RANGE }),
    sheets.spreadsheets.get({ spreadsheetId }),
  ]);

  const map = buildColumnMap((headerRes.data.values?.[0] ?? []) as string[]);
  const rows = parseRows((bodyRes.data.values ?? []) as string[][], map);

  const tab = meta.data.sheets?.find((s) => s.properties?.title === PRODUCT_SHEET_TAB);
  const sheetGid = tab?.properties?.sheetId;
  if (sheetGid == null) throw new Error(`Cannot find the "${PRODUCT_SHEET_TAB}" tab in the spreadsheet`);

  const byDbId = new Map(rows.filter((r) => r.dbId).map((r) => [r.dbId, r]));

  const found: { row: number; name: string; reason: string; id: string }[] = [];
  const missing: string[] = [];

  for (const target of TO_DELETE) {
    const row = byDbId.get(target.id);
    if (!row) {
      missing.push(`${target.name} (${target.id})`);
      continue;
    }
    found.push({ row: row.rowNumber, name: row.itemName, reason: target.reason, id: target.id });
  }

  console.log(`sheet has ${rows.length} rows\n`);
  console.log(`to delete (${found.length}):`);
  for (const f of found.sort((a, b) => a.row - b.row)) {
    console.log(`  row ${String(f.row).padStart(4)}  ${f.name.padEnd(20)} ${f.reason}`);
  }
  if (missing.length > 0) {
    console.log(`\nnot found in the sheet (already removed by the client?): ${missing.join(", ")}`);
  }
  console.log(`\nkept on purpose:`);
  for (const line of KEPT_ON_PURPOSE) console.log(`  ${line}`);

  if (!APPLY) {
    console.log("\nDry run. Re-run with --apply to delete these rows.");
    await prisma.$disconnect();
    return;
  }

  // Bottom-up, so each deletion cannot renumber the rows still to be removed.
  const ordered = [...found].sort((a, b) => b.row - a.row);
  await sheets.spreadsheets.batchUpdate({
    spreadsheetId,
    requestBody: {
      requests: ordered.map((f) => ({
        deleteDimension: {
          range: {
            sheetId: sheetGid,
            dimension: "ROWS",
            // The API is 0-indexed and end-exclusive; sheet row numbers are
            // 1-indexed, so row N is [N-1, N).
            startIndex: f.row - 1,
            endIndex: f.row,
          },
        },
      })),
    },
  });
  console.log(`\ndeleted ${ordered.length} rows from the sheet`);

  // The same partners are deactivated in the database rather than left live
  // until the next pull. A deleted row means the client does not want that
  // store recommended, and the next sync should not be what enforces it.
  const result = await prisma.product.updateMany({
    where: { id: { in: found.map((f) => f.id) } },
    data: { active: false },
  });
  console.log(`deactivated ${result.count} matching products in the database`);

  await prisma.$disconnect();
}


main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
