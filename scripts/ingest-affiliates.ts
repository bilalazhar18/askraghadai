import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";
import { ingestAllNetworks } from "../src/lib/affiliates/ingest";

/** Pulls every configured affiliate network into the catalog. */
async function main() {
  const results = await ingestAllNetworks();
  for (const r of results) {
    console.log(
      `${r.source.padEnd(10)} +${r.created} new  ~${r.updated} updated  -${r.deactivated} removed${
        r.skipped.length ? `  skipped: ${r.skipped.join("; ")}` : ""
      }`,
    );
  }

  const bySource = await prisma.product.groupBy({
    by: ["source"],
    where: { active: true },
    _count: { _all: true },
  });
  console.log("\nactive catalog by source:");
  bySource
    .sort((a, b) => b._count._all - a._count._all)
    .forEach((s) => console.log(`  ${String(s._count._all).padStart(4)}  ${s.source}`));
}

main()
  .catch((e) => {
    console.error("ERR", e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
