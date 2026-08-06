/**
 * Second opinion on every row the audit flagged.
 *
 * The audit fetches each link once. One timeout is not evidence a shop is
 * gone — 12go was flagged as an expired offer by the automated pass and is a
 * perfectly live travel partner — so nothing is removed on its say-so. Each
 * flagged link is retried three times with a long timeout, and only a link
 * that fails every attempt, or answers 404/410 every time, is called dead.
 */
import { PrismaClient } from "@prisma/client";
import { readFileSync, writeFileSync } from "node:fs";

const prisma = new PrismaClient();
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

type Row = { id: string; name: string; source: string; url: string | null; verdict: string; active?: boolean };

async function attempt(url: string): Promise<{ ok: boolean; status?: number }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45_000);
  try {
    const res = await fetch(url, { redirect: "follow", signal: ctl.signal, headers: { "user-agent": UA } });
    await res.text().catch(() => "");
    // 403 and 429 are bot defences, not death.
    if (res.status === 404 || res.status === 410 || res.status >= 500) return { ok: false, status: res.status };
    return { ok: true, status: res.status };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const report = JSON.parse(readFileSync("scripts/catalog-audit.json", "utf8")) as Row[];
  const flagged = report.filter((r) => ["dead-http", "dead-dns", "unreachable", "parked"].includes(r.verdict) && r.url);

  console.log(`re-checking ${flagged.length} flagged links, 3 attempts each\n`);
  const dead: Row[] = [];
  const alive: Row[] = [];

  for (const row of flagged) {
    let lastStatus: number | undefined;
    let ok = false;
    for (let i = 0; i < 3; i++) {
      const result = await attempt(row.url!);
      lastStatus = result.status ?? lastStatus;
      if (result.ok) { ok = true; break; }
    }
    (ok ? alive : dead).push(row);
    console.log(`  ${ok ? "alive" : "DEAD "}  ${row.name.padEnd(28)} [${row.source}]${row.active === false ? " (off)" : ""}  ${lastStatus ?? "no response"}`);
  }

  console.log(`\nconfirmed dead: ${dead.length}`);
  console.log(`recovered on retry (do NOT remove): ${alive.length} — ${alive.map((a) => a.name).join(", ")}`);
  writeFileSync("scripts/confirmed-dead.json", `${JSON.stringify(dead, null, 2)}\n`, "utf8");
  await prisma.$disconnect();
}

main().catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
