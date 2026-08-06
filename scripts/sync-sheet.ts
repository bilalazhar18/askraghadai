import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";
import { pullProductsFromSheet } from "../src/lib/sheets/sync";

/**
 * Pulls the Google Sheet into the database from the command line — the same
 * operation as the Sync button in the admin panel, for when you want it in a
 * terminal (first deploy, or checking what a sync would report).
 *
 *   npx tsx scripts/sync-sheet.ts
 */
async function main() {
  const before = await prisma.product.count({ where: { active: true } });
  const result = await pullProductsFromSheet();
  const after = await prisma.product.count({ where: { active: true } });

  console.log(`sheet rows:      ${result.total}`);
  console.log(`created:         ${result.created}`);
  console.log(`updated:         ${result.updated}`);
  console.log(`deactivated:     ${result.deactivated}   (rows no longer in the sheet)`);
  console.log(`re-embedded:     ${result.embedded}`);
  if (result.embeddingError) console.log(`embedding error: ${result.embeddingError}`);
  console.log(`active products: ${before} -> ${after}`);

  await prisma.$disconnect();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
