import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";
import { getVectorIndexStatus, syncProductEmbeddings } from "../src/lib/products/vector-index";

/**
 * Builds (or refreshes) the semantic index over the partner catalog.
 *
 * Normally unnecessary — a sheet sync and every admin product edit keep the
 * index current on their own. This exists for the first run after deploy, and
 * for rebuilding by hand if the embedding model or the indexed text changes.
 *
 *   npx tsx scripts/reindex-products.ts
 */
async function main() {
  const before = await getVectorIndexStatus();
  console.log(`index before: ${before.indexed} vectors`);

  const result = await syncProductEmbeddings();
  console.log(
    result.ok
      ? `embedded ${result.embedded}, unchanged ${result.skipped}, pruned ${result.removed}`
      : `FAILED: ${result.error}`,
  );

  const after = await getVectorIndexStatus();
  console.log(`index after: ${after.indexed} vectors`);
  await prisma.$disconnect();
  process.exit(result.ok ? 0 : 1);
}

main();
