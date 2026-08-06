import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";

/**
 * Adds the columns the hybrid override layer needs, without prisma db push.
 *
 * `db push` cannot be used on this database: the pgvector index lives in a
 * ProductEmbedding table created by raw SQL and deliberately kept out of
 * schema.prisma (its vector(1536) column has no Prisma type). Push treats any
 * table it does not know about as drift and offered to drop it — 221 live
 * embeddings — so schema changes here are applied as explicit statements.
 *
 * Every statement is idempotent, so re-running is safe.
 */
const STATEMENTS = [
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'sheet'`,
  `ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "externalId" TEXT`,
  `CREATE INDEX IF NOT EXISTS "Product_source_idx" ON "Product"("source")`,
  // NULLs compare as distinct in Postgres unique indexes, so every existing
  // sheet row (externalId NULL) coexists happily under this constraint.
  `CREATE UNIQUE INDEX IF NOT EXISTS "Product_source_externalId_key" ON "Product"("source", "externalId")`,
];

async function main() {
  for (const sql of STATEMENTS) {
    await prisma.$executeRawUnsafe(sql);
    console.log("ok:", sql.slice(0, 78));
  }

  const counts = await prisma.$queryRawUnsafe<{ source: string; n: bigint }[]>(
    `SELECT "source", COUNT(*)::bigint AS n FROM "Product" GROUP BY "source" ORDER BY n DESC`,
  );
  console.log("\nrows by source:");
  counts.forEach((c) => console.log(`  ${String(c.n).padStart(4)}  ${c.source}`));

  const embeddings = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT COUNT(*)::bigint AS n FROM "ProductEmbedding"`,
  );
  console.log(`\nProductEmbedding rows still present: ${embeddings[0]?.n}`);
}

main()
  .catch((e) => {
    console.error("ERR", e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
