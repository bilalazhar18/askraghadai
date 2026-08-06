/**
 * Fills in the Arabic name for every partner that does not have one.
 *
 * Arabic is the site's primary language and not one of the 277 partners had an
 * Arabic name, because the sheet has a single English "Item Name" column that
 * the sync copied into both name fields. See partner-names.ts for the full
 * story and the precedence rules.
 *
 * Two things make this worth doing with a model rather than a transliteration
 * table. Roughly half the catalog is Saudi shops whose names are Arabic
 * already and merely reached the sheet in Latin letters — "Alfakhama" is
 * الفخامة and "Ra7t Qlb" is راحة قلب typed in chat Arabic — so the job is to
 * restore the original, not spell it out phonetically. The other half are
 * global brands, most of which have one spelling Saudi shoppers actually use
 * (نمشي, أمازون) and which should be left in Latin script when they do not.
 *
 * Output goes to src/lib/i18n/partner-names.generated.json as well as the
 * database, so the result is reviewable in the diff, survives a rebuilt
 * database, and can be corrected by hand.
 *
 * Run with --apply to write; without it, it prints the proposed names only.
 */
import { PrismaClient } from "@prisma/client";
import OpenAI from "openai";
import { readFileSync, writeFileSync } from "node:fs";
import { curatedKeys, localizePartnerName, normalizePartnerKey } from "../src/lib/i18n/partner-names";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");
const MODEL = "gpt-5.6-terra";
const GENERATED_PATH = "src/lib/i18n/partner-names.generated.json";
const BATCH_SIZE = 25;

const SYSTEM = `You localise affiliate shop names into Arabic for a Saudi luxury shopping assistant.

For each name you are given, return the name as a Saudi shopper would see or say it in Arabic.

Rules:
- Many of these are Arabic businesses whose names reached us in Latin letters. Restore the real Arabic name rather than transliterating letter by letter: "Alfakhama" is الفخامة, "Ra7t Qlb" is راحة قلب, "Shmoool" is شمول, "Zukhrf" is زخرف. Chat-Arabic digits (7 = ح, 3 = ع, 2 = ء, 5 = خ) are a strong signal that this is what you are looking at.
- Global brands: use the spelling Saudi shoppers actually use if there is a settled one (Namshi = نمشي, Amazon = أمازون, Booking = بوكينج). If a brand is normally written in Latin script even in Arabic contexts — many fashion and tech labels are — keep it in Latin script. A brand written the way nobody writes it is worse than one left in English.
- Keep a qualifier in brackets as part of the name, translated: "Amazon (Perfumes)" becomes "أمازون — عطور".
- Never translate a proper name into its literal meaning. "Lush Flowers" is a shop, not a description of flowers.
- Do not add words that are not in the original. No "متجر" unless the English says "Store".
- If you genuinely cannot tell what the name should be in Arabic, return the original unchanged.

Return ONLY a JSON object mapping each input name to its Arabic name. No prose, no code fence.`;

type Row = { id: string; nameEn: string; nameAr: string; descriptionEn: string | null; category: string };

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function localiseBatch(client: OpenAI, rows: Row[]): Promise<Record<string, string>> {
  // The description and category are context, not output — "Perfumes" as a
  // shop name is meaningless on its own, and several rows are named after
  // what they sell rather than who they are.
  const payload = rows.map((r) => ({
    name: r.nameEn,
    sells: (r.descriptionEn ?? "").slice(0, 160) || r.category,
  }));

  const response = await client.chat.completions.create({
    model: MODEL,
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: JSON.stringify(payload, null, 1) },
    ],
    response_format: { type: "json_object" },
  });

  const text = response.choices[0]?.message?.content?.trim() ?? "{}";
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim()) out[key] = value.trim();
    }
    return out;
  } catch {
    console.warn("  ! unparseable response for this batch, skipping it");
    return {};
  }
}

async function main() {
  const products = await prisma.product.findMany({
    where: { active: true },
    select: { id: true, nameEn: true, nameAr: true, descriptionEn: true, category: true },
    orderBy: { nameEn: "asc" },
  });

  const curated = curatedKeys();
  const needsName = products.filter((p) => {
    const key = normalizePartnerKey(p.nameEn);
    if (curated.has(key)) return false; // hand-checked already
    return p.nameAr === p.nameEn; // no Arabic name of its own
  });

  console.log(`${products.length} active partners`);
  console.log(`${products.length - needsName.length} already named (curated or set), ${needsName.length} to generate`);

  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY?.trim(), timeout: 120_000, maxRetries: 2 });

  const generated: Record<string, string> = {};
  const batches = chunk(needsName, BATCH_SIZE);
  for (const [i, batch] of batches.entries()) {
    console.log(`batch ${i + 1}/${batches.length} (${batch.length} names)…`);
    const named = await localiseBatch(client, batch);
    for (const row of batch) {
      const arabic = named[row.nameEn];
      // A model that echoes the English name is telling us it has no Arabic
      // form for this brand, which is a legitimate answer — Latin-script
      // brands stay Latin. Storing it would only make the fallback ambiguous.
      //
      // The check is on script, not on string equality: the first run stored
      // "Viagogo" as "viagogo", which passed an equality test while being the
      // same name in the same alphabet, only worse.
      if (!arabic || !/[؀-ۿ]/.test(arabic)) continue;
      generated[normalizePartnerKey(row.nameEn)] = arabic;
    }
  }

  // Merge over whatever is already on disk so a re-run tops up rather than
  // discarding names that were reviewed by hand after the last run.
  let existing: Record<string, string> = {};
  try {
    existing = JSON.parse(readFileSync(GENERATED_PATH, "utf8")) as Record<string, string>;
  } catch {
    /* first run */
  }
  const merged = { ...existing, ...generated };

  console.log(`\ngenerated ${Object.keys(generated).length} Arabic names (${Object.keys(merged).length} on file in total)\n`);
  for (const row of needsName.slice(0, 40)) {
    const arabic = generated[normalizePartnerKey(row.nameEn)];
    if (arabic) console.log(`  ${row.nameEn.padEnd(38)} → ${arabic}`);
  }

  if (!APPLY) {
    console.log("\nDry run. Re-run with --apply to write the file and the database.");
    await prisma.$disconnect();
    return;
  }

  writeFileSync(GENERATED_PATH, `${JSON.stringify(merged, null, 2)}\n`, "utf8");

  // Written to the database too, so the Arabic site does not depend on a
  // rebuild to show them, and so pushProductsToSheet can offer them back to
  // the client for correction.
  let written = 0;
  for (const product of products) {
    const arabic = localizePartnerNameWith(merged, product.nameEn);
    if (!arabic || arabic === product.nameAr) continue;
    await prisma.product.update({ where: { id: product.id }, data: { nameAr: arabic } });
    written++;
  }
  console.log(`\nwrote ${GENERATED_PATH} and updated ${written} partner rows`);
  await prisma.$disconnect();
}

/**
 * Same precedence as localizePartnerName, but against the map we have just
 * built rather than the one bundled at import time — this process loaded the
 * old JSON before it was rewritten.
 */
function localizePartnerNameWith(map: Record<string, string>, nameEn: string): string | null {
  return localizePartnerName(nameEn) ?? map[normalizePartnerKey(nameEn)] ?? null;
}

main().catch(async (err) => {
  console.error(err);
  await prisma.$disconnect();
  process.exit(1);
});
