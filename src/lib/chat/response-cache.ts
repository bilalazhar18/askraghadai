import type { ChatProduct } from "@/lib/products/types";

/**
 * Short-lived cache of complete chat answers.
 *
 * The client reported a cost spike from very few searches, and the shape of
 * this workload explains it: one message can run four model round trips, each
 * re-sending the system prompt, the conversation and every tool result so far.
 * A repeated question therefore costs the same as a new one, and the questions
 * people ask a shopping assistant repeat heavily — "evening dress", "أريد عطر",
 * the category chips on the homepage, and the client's own testing.
 *
 * So an identical opening question inside the window is answered from here for
 * zero tokens.
 *
 * Deliberately narrow, because a wrong cache hit is worse than a cache miss:
 *
 *  - Only first-turn questions. Once there is history the answer depends on
 *    the conversation, and two people asking the same follow-up mean different
 *    things by it.
 *  - The key carries everything that changes the answer: wording, language,
 *    the category being browsed, the visitor's country (which decides which
 *    partners are even eligible) and any stated budget.
 *  - Nothing is cached for a signed-in user's saved conversation — the reply
 *    still gets persisted normally by the caller.
 */

export type CachedReply = {
  answer: string;
  products: ChatProduct[];
  fallbackGrid: boolean;
  isBundle: boolean;
};

type Entry = { value: CachedReply; expiresAt: number };

/**
 * Fifteen minutes. Long enough to absorb a burst of testing or a page of
 * shoppers asking the same thing, short enough that a sheet edit reaches
 * everyone quickly — the catalog cache behind it is only two minutes, so a
 * longer window here would be the thing making the site look stale.
 */
const TTL_MS = 15 * 60 * 1000;
const MAX_ENTRIES = 300;

const cache = new Map<string, Entry>();

let hits = 0;
let misses = 0;

/** Same question asked two different ways should still be one key. */
function normalizeQuery(query: string): string {
  return query
    .toLowerCase()
    .replace(/[ً-ٟ]/g, "") // Arabic diacritics
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function buildCacheKey(parts: {
  query: string;
  locale: string;
  category?: string;
  country?: string | null;
  budget?: { amount: number; currency: string } | null;
}): string {
  return [
    normalizeQuery(parts.query),
    parts.locale,
    parts.category ?? "-",
    parts.country ?? "-",
    parts.budget ? `${parts.budget.amount}${parts.budget.currency}` : "-",
  ].join("|");
}

export function getCachedReply(key: string): CachedReply | null {
  const entry = cache.get(key);
  if (!entry) {
    misses++;
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    misses++;
    return null;
  }
  // Refresh recency so the popular questions are the ones that survive.
  cache.delete(key);
  cache.set(key, entry);
  hits++;
  return entry.value;
}

export function setCachedReply(key: string, value: CachedReply): void {
  // An answer with no cards is usually a clarifying question or a refusal.
  // Those are cheap to regenerate and the least useful thing to serve twice,
  // so the window is spent on answers that actually cost tool calls.
  if (value.products.length === 0) return;

  if (cache.size >= MAX_ENTRIES) {
    // Map preserves insertion order and every read re-inserts, so the first
    // key is the least recently used.
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { value, expiresAt: Date.now() + TTL_MS });
}

/** Dropped whenever the catalog changes, so a cached answer cannot outlive its stores. */
export function invalidateResponseCache(): void {
  cache.clear();
}

export function getResponseCacheStats() {
  const total = hits + misses;
  return {
    size: cache.size,
    hits,
    misses,
    hitRate: total > 0 ? Number(((hits / total) * 100).toFixed(1)) : 0,
  };
}
