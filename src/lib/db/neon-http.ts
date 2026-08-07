import { neon, neonConfig } from "@neondatabase/serverless";
import { getDatabaseUrl } from "@/lib/db/connection-string";

neonConfig.poolQueryViaFetch = true;

let sql: ReturnType<typeof neon> | null = null;
let cachedUrl = "";

import { prisma } from "@/lib/db/prisma";

export function getNeonSql() {
  const url = getDatabaseUrl();
  const isLocal = url.includes("localhost") || url.includes("127.0.0.1");
  
  if (isLocal) {
    // Mock the Neon sql tag using Prisma's $queryRaw tag for local dev
    return ((strings: TemplateStringsArray, ...values: any[]) => {
       return prisma.$queryRaw(strings, ...values);
    }) as any;
  }

  if (!sql || cachedUrl !== url) {
    sql = neon(url);
    cachedUrl = url;
  }
  return sql;
}

/** Lightweight connectivity probe used by /api/health. */
export async function pingDatabase(): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
}> {
  const started = Date.now();
  try {
    await getNeonSql()`SELECT 1 AS ok`;
    return { ok: true, latencyMs: Date.now() - started };
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: raw.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[redacted]").slice(0, 300),
    };
  }
}
