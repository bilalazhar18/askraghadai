import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";

/**
 * Adds the column the loyalty loop saves a shopper's preferences into.
 *
 * Applied as explicit SQL rather than with `prisma db push`, for the same
 * reason as scripts/migrate-product-source.ts: the pgvector index lives in a
 * ProductEmbedding table that is deliberately absent from schema.prisma, and
 * push treats it as drift and offers to drop it — 221 live embeddings.
 *
 * Idempotent, so re-running is safe.
 */
const STATEMENTS = [
  `ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "preferences" JSONB`,
];

async function main() {
  for (const sql of STATEMENTS) {
    await prisma.$executeRawUnsafe(sql);
    console.log("ok:", sql);
  }

  const [{ n }] = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT COUNT(*)::bigint AS n FROM "User" WHERE "preferences" IS NOT NULL`,
  );
  const [{ total }] = await prisma.$queryRawUnsafe<{ total: bigint }[]>(
    `SELECT COUNT(*)::bigint AS total FROM "User"`,
  );
  console.log(`\nusers with saved preferences: ${n} / ${total}`);
}

main()
  .catch((e) => {
    console.error("ERR", e.message);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
