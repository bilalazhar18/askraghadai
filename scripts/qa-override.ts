export {};

import "dotenv/config";
import { prisma } from "../src/lib/db/prisma";
import { getShoppableCatalog, invalidateCatalogCache } from "../src/lib/products/catalog-cache";

/** Proves the hybrid rule: the sheet always wins over an API-imported twin. */
function key(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function main() {
  let fails = 0;
  invalidateCatalogCache();
  const catalog = await getShoppableCatalog();

  const all = await prisma.product.findMany({
    where: { active: true, AND: [{ affiliateUrl: { not: null } }, { NOT: { affiliateUrl: "" } }] },
  });

  const sheetKeys = new Set(all.filter((p) => p.source === "sheet").map((p) => key(p.nameEn)));
  const apiTwins = all.filter((p) => p.source !== "sheet" && sheetKeys.has(key(p.nameEn)));

  console.log(`catalog after override: ${catalog.length} (raw active: ${all.length})`);
  console.log(`\nStores present in BOTH the sheet and a network: ${apiTwins.length}`);
  apiTwins.slice(0, 12).forEach((p) => console.log(`  ${p.nameEn}  [${p.source}]`));

  const survived = apiTwins.filter((t) => catalog.some((c) => c.id === t.id));
  const ok = survived.length === 0;
  if (!ok) fails++;
  console.log(
    `\n${ok ? "PASS" : "FAIL"}  API twins suppressed: ${apiTwins.length - survived.length}/${apiTwins.length}` +
      (survived.length ? `  STILL SHOWING: ${survived.map((p) => p.nameEn).join(", ")}` : ""),
  );

  // Every duplicated store must still be reachable — via the sheet's own row.
  const missing = [...new Set(apiTwins.map((p) => key(p.nameEn)))].filter(
    (k) => !catalog.some((c) => key(c.nameEn) === k),
  );
  const reachable = missing.length === 0;
  if (!reachable) fails++;
  console.log(`${reachable ? "PASS" : "FAIL"}  every overridden store still reachable from the sheet`);

  // A store switched off in the sheet must not reappear from a network.
  const offInSheet = await prisma.product.findMany({
    where: { source: "sheet", active: false },
    select: { nameEn: true },
  });
  const leaked = catalog.filter((c) => c.source !== "sheet" && offInSheet.some((s) => key(s.nameEn) === key(c.nameEn)));
  const noLeak = leaked.length === 0;
  if (!noLeak) fails++;
  console.log(
    `${noLeak ? "PASS" : "FAIL"}  stores disabled in the sheet stay hidden (${offInSheet.length} disabled rows checked)`,
  );

  console.log(`\n${fails === 0 ? "ALL PASSED" : `${fails} FAILED`}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
