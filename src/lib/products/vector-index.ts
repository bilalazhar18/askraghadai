import { createHash } from "crypto";
import type { Product } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { embedQueryCached, embedTexts, isOpenAIConfigured } from "@/lib/rag/openai-rag";

/**
 * Semantic index over the partner catalog.
 *
 * The keyword scorer in products/store.ts can only match words that literally
 * appear in a row. Most rows are stores, described at store level ("a store
 * specialised in perfumes crafted from the finest ingredients"), so a real
 * question — "what do I wear to a wedding", "trip to Phuket", "شي يناسب
 * البشرة الدهنية" — shares almost no tokens with the row that should answer
 * it, and the search returns either nothing or whichever generic mega-store
 * happened to share a word. Embeddings close that gap: the row and the
 * question are compared by meaning, not spelling.
 *
 * Stored in Postgres with pgvector (0.8.1, already available on the project's
 * Neon instance) rather than a separate vector service — the catalog is ~100
 * rows and already lives in this database, so a second system would add an
 * operational dependency and a sync problem without buying any recall.
 *
 * Prisma has no first-class `vector` type, so the table is created and queried
 * through raw SQL. It is deliberately NOT declared in schema.prisma: doing so
 * would need `Unsupported("vector(1536)")`, and a future `prisma db push`
 * against the live database is a bigger risk than the drift.
 */

/** Matches text-embedding-3-small, the model used everywhere else here. */
const EMBEDDING_DIMENSIONS = 1536;
const TABLE = `"ProductEmbedding"`;

let tableReady: Promise<boolean> | null = null;

/**
 * Creates the table on first use so a fresh deployment needs no migration
 * step. Cached as a promise: concurrent chat requests on a cold server would
 * otherwise all issue the same DDL.
 */
export function ensureVectorTable(): Promise<boolean> {
  if (!tableReady) {
    tableReady = (async () => {
      try {
        // Extension is already enabled on the database, running CREATE EXTENSION over pooler fails.
        await prisma.$executeRawUnsafe(
          `CREATE TABLE IF NOT EXISTS ${TABLE} (
             "productId"   TEXT PRIMARY KEY,
             "contentHash" TEXT NOT NULL,
             "embedding"   vector(${EMBEDDING_DIMENSIONS}) NOT NULL,
             "updatedAt"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
           )`,
        );
        // Cosine distance, matching the <=> operator used by searchByVector.
        // At ~100 rows an index changes nothing measurable, but it keeps the
        // query plan stable if the catalog grows by an order of magnitude.
        await prisma.$executeRawUnsafe(
          `CREATE INDEX IF NOT EXISTS "ProductEmbedding_embedding_idx"
             ON ${TABLE} USING hnsw ("embedding" vector_cosine_ops)`,
        );
        return true;
      } catch (error) {
        console.error("[vector-index] setup failed", error);
        tableReady = null; // let a later request retry rather than staying broken
        return false;
      }
    })();
  }
  return tableReady;
}

/**
 * What gets embedded for one partner row.
 *
 * Every sheet-curated field is included, each labelled, so the vector encodes
 * "this is a travel partner selling hotel bookings for the GCC" rather than a
 * bag of words. Keywords_Tags is repeated last because it is the column the
 * client actually maintains per row and is the strongest signal of intent.
 */
export function buildEmbeddingText(product: Product): string {
  const parts = [
    `Category: ${product.category}`,
    product.subcategory ? `Subcategory: ${product.subcategory}` : "",
    `Name: ${product.nameEn}`,
    product.nameAr && product.nameAr !== product.nameEn ? `Arabic name: ${product.nameAr}` : "",
    product.descriptionEn ? `Description: ${product.descriptionEn}` : "",
    product.descriptionAr ? `Arabic description: ${product.descriptionAr}` : "",
    product.tags ? `Keywords: ${product.tags}` : "",
    product.targetCountries ? `Available in: ${product.targetCountries}` : "",
  ];
  return parts.filter(Boolean).join("\n");
}

function hashContent(text: string): string {
  return createHash("sha1").update(text).digest("hex");
}

/** pgvector's text input format. */
function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

export type EmbedSyncResult = {
  embedded: number;
  skipped: number;
  removed: number;
  ok: boolean;
  error?: string;
};

/**
 * Brings the index in line with the catalog.
 *
 * Only rows whose embedded text actually changed are re-sent to OpenAI — a
 * repeat sync of an unchanged sheet costs nothing. Rows that left the catalog
 * have their vectors dropped so a deactivated partner cannot resurface.
 */
export async function syncProductEmbeddings(products?: Product[]): Promise<EmbedSyncResult> {
  const result: EmbedSyncResult = { embedded: 0, skipped: 0, removed: 0, ok: false };
  // Pruning is only meaningful for a full pass. When the caller hands in a
  // subset — one product just edited in the admin panel — "everything not in
  // this list" is the entire rest of the catalog, and deleting it would empty
  // the index on a single-row save.
  const isFullSync = products === undefined;

  if (!isOpenAIConfigured()) {
    return { ...result, error: "OPENAI_API_KEY is not configured" };
  }
  if (!(await ensureVectorTable())) {
    return { ...result, error: "pgvector table unavailable" };
  }

  try {
    const rows = products ?? (await prisma.product.findMany());
    const existing = await prisma.$queryRawUnsafe<{ productId: string; contentHash: string }[]>(
      `SELECT "productId", "contentHash" FROM ${TABLE}`,
    );
    const existingHashes = new Map(existing.map((r) => [r.productId, r.contentHash]));

    const stale: { product: Product; text: string; hash: string }[] = [];
    for (const product of rows) {
      const text = buildEmbeddingText(product);
      const hash = hashContent(text);
      if (existingHashes.get(product.id) === hash) {
        result.skipped++;
        continue;
      }
      stale.push({ product, text, hash });
    }

    if (stale.length > 0) {
      const vectors = await embedTexts(
        stale.map((s) => s.text),
        { batchSize: 32, pauseMs: 0 },
      );
      for (let i = 0; i < stale.length; i++) {
        const vector = vectors[i];
        if (!vector || vector.length !== EMBEDDING_DIMENSIONS) continue;
        await prisma.$executeRawUnsafe(
          `INSERT INTO ${TABLE} ("productId", "contentHash", "embedding", "updatedAt")
           VALUES ($1, $2, $3::vector, NOW())
           ON CONFLICT ("productId") DO UPDATE
             SET "contentHash" = EXCLUDED."contentHash",
                 "embedding"   = EXCLUDED."embedding",
                 "updatedAt"   = NOW()`,
          stale[i].product.id,
          stale[i].hash,
          toVectorLiteral(vector),
        );
        result.embedded++;
      }
    }

    // Vectors for products that no longer exist at all. Deactivated rows keep
    // theirs: searchByVector joins Product and filters on active, and keeping
    // the vector means re-activating a partner in the sheet costs no re-embed.
    const liveIds = rows.map((p) => p.id);
    if (isFullSync && liveIds.length > 0) {
      const placeholders = liveIds.map((_, i) => `$${i + 1}`).join(",");
      result.removed = await prisma.$executeRawUnsafe(
        `DELETE FROM ${TABLE} WHERE "productId" NOT IN (${placeholders})`,
        ...liveIds,
      );
    }

    result.ok = true;
    return result;
  } catch (error) {
    console.error("[vector-index] sync failed", error);
    return { ...result, error: error instanceof Error ? error.message : "embedding sync failed" };
  }
}

/** Drops one product's vector, for a hard delete in the admin panel. */
export async function removeProductEmbedding(productId: string): Promise<void> {
  if (!(await ensureVectorTable())) return;
  await prisma.$executeRawUnsafe(`DELETE FROM ${TABLE} WHERE "productId" = $1`, productId);
}

export type VectorHit = { id: string; similarity: number };

/**
 * Nearest partners for a free-text item, restricted to shoppable rows.
 *
 * The category filter is applied in SQL rather than after ranking: without it
 * a semantically close row from another category ("Kitchen, Lifestyle &
 * Coffee World" for a body-care query) can outrank the correct one and eat
 * the whole result window — the cross-category bleed the client reported.
 */
export async function searchByVector(
  query: string,
  opts: { category?: string; limit?: number } = {},
): Promise<VectorHit[]> {
  const { category, limit = 8 } = opts;
  if (!query.trim() || !isOpenAIConfigured()) return [];
  if (!(await ensureVectorTable())) return [];

  const vector = await embedQueryCached(query).catch(() => null);
  if (!vector) return [];

  try {
    const params: unknown[] = [toVectorLiteral(vector)];
    let categoryClause = "";
    if (category) {
      params.push(category);
      categoryClause = `AND p."category" = $${params.length}`;
    }
    params.push(limit);
    const limitParam = `$${params.length}`;

    const rows = await prisma.$queryRawUnsafe<{ id: string; similarity: number }[]>(
      `SELECT p."id" AS id,
              1 - (e."embedding" <=> $1::vector) AS similarity
         FROM ${TABLE} e
         JOIN "Product" p ON p."id" = e."productId"
        WHERE p."active" = true
          AND p."affiliateUrl" IS NOT NULL
          AND p."affiliateUrl" <> ''
          ${categoryClause}
        ORDER BY e."embedding" <=> $1::vector
        LIMIT ${limitParam}`,
      ...params,
    );

    return rows.map((r) => ({ id: r.id, similarity: Number(r.similarity) }));
  } catch (error) {
    console.error("[vector-index] search failed", error);
    return [];
  }
}

export async function getVectorIndexStatus() {
  try {
    if (!(await ensureVectorTable())) return { ready: false, indexed: 0 };
    const rows = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
      `SELECT COUNT(*)::bigint AS count FROM ${TABLE}`,
    );
    const indexed = Number(rows[0]?.count ?? 0);
    return { ready: indexed > 0, indexed };
  } catch {
    return { ready: false, indexed: 0 };
  }
}
