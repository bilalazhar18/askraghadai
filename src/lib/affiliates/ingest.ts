import { prisma } from "@/lib/db/prisma";
import { localizePartnerName } from "@/lib/i18n/partner-names";
import { partnerIdentityKey } from "@/lib/products/identity";
import { inferCategoryId } from "@/lib/sheets/category-map";
import { invalidateCatalogCache } from "@/lib/products/catalog-cache";
import { syncProductEmbeddings } from "@/lib/products/vector-index";
import {
  isAdmitadConfigured,
  listConnectedCampaigns,
  listCoupons,
  generateDeeplink,
} from "./admitad";
import { isDcmConfigured, listOffers, getTrackingLink } from "./dcm";

/**
 * Imports the affiliate networks into the same catalog the sheet feeds.
 *
 * Partners from Admitad and DCMnetwork become ordinary Product rows, marked
 * with the network they came from. That is deliberate: retrieval, ranking,
 * geo-filtering, embeddings and the chat tools already work well against that
 * table, and giving API partners their own parallel path would mean
 * maintaining all of it twice and would make the client's override rule
 * impossible to state simply.
 *
 * The rule the client called critical — a manual sheet entry always wins over
 * API data — is enforced by never touching a row whose source is "sheet", and
 * by suppressing an API partner at read time when the sheet already covers the
 * same store. See applySheetOverride in catalog-cache.
 */

export type IngestResult = {
  source: string;
  created: number;
  updated: number;
  deactivated: number;
  skipped: string[];
};

/** GCC + Egypt: the markets this site actually serves. */
const SERVED_REGIONS = new Set(["SA", "AE", "KW", "QA", "BH", "OM", "EG"]);

/**
 * Country scope for a partner, in the same vocabulary the sheet uses.
 *
 * A worldwide programme is stored as "global" rather than its full country
 * list — several of them list 200+ countries, and servesCountry already treats
 * "global" as serving everyone.
 */
function toTargetCountries(regions: string[]): string {
  if (regions.length === 0) return "global";
  if (regions.length > 20) return "global";
  const served = regions.filter((r) => SERVED_REGIONS.has(r.toUpperCase()));
  if (served.length === 0) return regions.slice(0, 8).join(", ");
  return served.join(", ");
}

/**
 * Whether a partner is worth importing at all.
 *
 * A programme that serves none of our markets can never be recommended — the
 * geo filter would drop it on every query — so importing it only adds noise to
 * ranking and cost to the embedding index.
 */
function servesOurMarkets(regions: string[]): boolean {
  if (regions.length === 0 || regions.length > 20) return true; // global
  return regions.some((r) => SERVED_REGIONS.has(r.toUpperCase()));
}

/**
 * Best category for an imported partner.
 *
 * Networks classify with their own taxonomy ("Personal Care & Pharmacy",
 * "Marketplaces"), so the label, the partner name and its description are all
 * offered to the same keyword inference the sheet uses. A partner that matches
 * nothing recognisable is filed under home — the lifestyle catch-all — rather
 * than an invented category that no search can reach.
 */
function resolveCategory(...hints: string[]): string {
  for (const hint of hints) {
    const id = inferCategoryId(hint.toLowerCase());
    if (id) return id;
  }
  return "home";
}

type IncomingPartner = {
  externalId: string;
  name: string;
  description: string;
  affiliateUrl: string;
  category: string;
  targetCountries: string;
  tags: string;
  discountCode?: string;
};

/**
 * Writes one network's partners into the catalog.
 *
 * Rows are matched on (source, externalId), so a partner that is re-imported
 * updates in place and keeps its id — which matters because the embedding
 * index and any conversation history reference that id.
 *
 * A partner the client already lists in his sheet is NOT imported again.
 * Matching on (source, externalId) alone cannot see those rows — they have no
 * external id — so the first scheduled run created a second, network-owned
 * copy of every partner the sheet already had: 31 duplicate pairs in one
 * night, each one a store that could now appear twice in the same answer with
 * two different links. The sheet is the client's own curation, with his
 * subcategory, his tags and his negotiated link, so it wins; the network row
 * is skipped rather than merged, and the only thing taken from it is a
 * discount code the sheet row does not have.
 */
async function upsertPartners(source: string, partners: IncomingPartner[]): Promise<IngestResult> {
  const result: IngestResult = { source, created: 0, updated: 0, deactivated: 0, skipped: [] };

  const existing = await prisma.product.findMany({ where: { source } });
  const byExternalId = new Map(existing.map((p) => [p.externalId ?? "", p]));

  // Everything already in the catalog under a DIFFERENT source, indexed by
  // name, so an incoming partner can be recognised as one we already carry.
  const foreign = await prisma.product.findMany({
    where: { source: { not: source } },
    select: { id: true, nameEn: true, discountCode: true, source: true },
  });
  const foreignByName = new Map(foreign.map((p) => [partnerIdentityKey(p.nameEn), p]));

  const seen = new Set<string>();

  for (const partner of partners) {
    seen.add(partner.externalId);
    const current = byExternalId.get(partner.externalId);

    // Checked for every incoming partner, not only the new ones.
    //
    // Restricting this to `!current` fixed half the problem and left the worse
    // half: the duplicate rows this import had already created still matched by
    // (source, externalId), so the next run wrote active: true straight back
    // over them and every retired duplicate returned. The catalogue went from
    // 157 partners to 183 between one import and the next.
    const alreadyCarried = foreignByName.get(partnerIdentityKey(partner.name));
    if (alreadyCarried) {
      // The code is the one thing the network knows and the sheet may not.
      if (partner.discountCode && !alreadyCarried.discountCode) {
        await prisma.product.update({
          where: { id: alreadyCarried.id },
          data: { discountCode: partner.discountCode },
        });
        result.updated++;
      }
      // A network copy that already exists stays retired rather than being
      // left to drift back into the catalogue on the next cycle.
      if (current?.active) {
        await prisma.product.update({ where: { id: current.id }, data: { active: false } });
        result.deactivated++;
      }
      result.skipped.push(`${partner.name} (already in catalog from ${alreadyCarried.source})`);
      continue;
    }

    const data = {
      category: partner.category,
      subcategory: null,
      nameEn: partner.name,
      // Falls back to the English name only when we have no Arabic form for
      // this brand — see partner-names.ts.
      nameAr: localizePartnerName(partner.name) ?? partner.name,
      descriptionEn: partner.description || null,
      affiliateUrl: partner.affiliateUrl,
      discountCode: partner.discountCode ?? null,
      targetCountries: partner.targetCountries,
      tags: partner.tags,
      currency: "SAR",
      active: true,
      source,
      externalId: partner.externalId,
    };

    if (current) {
      // Only write when something actually differs.
      //
      // This used to update unconditionally, which was harmless while the
      // import was run by hand but is not once it runs on a schedule: an
      // update counts as a change, any change re-embeds the whole catalog,
      // and re-importing an unchanged network would therefore buy a full set
      // of embeddings every cycle for no new information. A network that has
      // not moved should now cost nothing but the API read.
      const changedFields = (Object.keys(data) as (keyof typeof data)[]).filter(
        (key) => (current as unknown as Record<string, unknown>)[key] !== data[key],
      );
      if (changedFields.length > 0) {
        await prisma.product.update({ where: { id: current.id }, data });
        result.updated++;
      }
    } else {
      await prisma.product.create({ data });
      result.created++;
    }
  }

  // A partner we are no longer approved for must stop being recommended: its
  // link would still resolve but the sale would not be attributed, and the
  // programme may have ended entirely.
  const stale = existing.filter((p) => p.active && !seen.has(p.externalId ?? ""));
  if (stale.length > 0) {
    await prisma.product.updateMany({
      where: { id: { in: stale.map((p) => p.id) } },
      data: { active: false },
    });
    result.deactivated = stale.length;
  }

  return result;
}

/** Admitad advertisers this publisher is approved for, with their live coupons. */
export async function ingestAdmitad(): Promise<IngestResult> {
  if (!isAdmitadConfigured()) {
    return { source: "admitad", created: 0, updated: 0, deactivated: 0, skipped: ["not configured"] };
  }

  const [campaigns, coupons] = await Promise.all([listConnectedCampaigns(), listCoupons()]);

  // One live code per advertiser is enough for a card; the assistant quotes it
  // in the text and the shopper applies it at checkout.
  const codeByCampaign = new Map<number, string>();
  for (const coupon of coupons) {
    if (coupon.promocode && !codeByCampaign.has(coupon.campaignId)) {
      codeByCampaign.set(coupon.campaignId, coupon.promocode);
    }
  }

  const partners: IncomingPartner[] = [];
  for (const campaign of campaigns) {
    if (!servesOurMarkets(campaign.regions)) continue;

    // Every buy link is minted by the network against this ad space. A partner
    // whose link cannot be generated is skipped rather than stored with its
    // bare site URL, which would send traffic that earns nothing.
    const link = await generateDeeplink(campaign.id, campaign.siteUrl);
    if (!link) continue;

    partners.push({
      externalId: String(campaign.id),
      // Programme names carry operational suffixes the shopper should never
      // see — "Vperfumes GCC Links& Offline codes" is the store "Vperfumes".
      name: cleanPartnerName(campaign.name),
      description: campaign.description.slice(0, 400),
      affiliateUrl: link,
      category: resolveCategory(campaign.categories.join(" "), campaign.name, campaign.description),
      targetCountries: toTargetCountries(campaign.regions),
      tags: [...campaign.categories, cleanPartnerName(campaign.name)].join(", ").slice(0, 300),
      discountCode: codeByCampaign.get(campaign.id),
    });
  }

  return upsertPartners("admitad", partners);
}

/** DCMnetwork offers this affiliate is approved to run. */
export async function ingestDcm(): Promise<IngestResult> {
  if (!isDcmConfigured()) {
    return { source: "dcm", created: 0, updated: 0, deactivated: 0, skipped: ["not configured"] };
  }

  const offers = await listOffers();
  const partners: IncomingPartner[] = [];

  for (const offer of offers) {
    if (!servesOurMarkets(offer.countries)) continue;
    const link = await getTrackingLink(offer.id);
    if (!link) continue;

    const name = cleanPartnerName(offer.name);
    partners.push({
      externalId: offer.id,
      name,
      description: offer.description.slice(0, 400),
      affiliateUrl: link,
      category: resolveCategory(offer.name, offer.description),
      targetCountries: toTargetCountries(offer.countries),
      tags: name,
    });
  }

  return upsertPartners("dcm", partners);
}

/**
 * Strips the operational wrapper networks put around a store's name.
 *
 * Programmes are named for the affiliate manager, not the shopper: "Agoda
 * Hotels | GCC | Links", "Vperfumes GCC Links& Offline codes", "Aliexpress
 * WW". Left alone those strings appear on the card and in the assistant's
 * text, which reads like an internal system leaked into the answer.
 */
export function cleanPartnerName(raw: string): string {
  let name = raw.split("|")[0];
  name = name.replace(
    /\b(links?|offline codes?|coupons?|promo codes?|tracking|excl\.?|incl\.?|only|new|cps|cpa|cpl|ww|gcc|ksa|uae|sa|ae|kw|qa|bh|om|eg|global|many geos)\b/gi,
    " ",
  );
  name = name.replace(/[&,\-–—]+\s*$/g, "").replace(/\s+/g, " ").trim();
  return name || raw.split("|")[0].trim();
}

/** Runs every configured network, then refreshes the search index. */
export async function ingestAllNetworks(): Promise<IngestResult[]> {
  const results: IngestResult[] = [];

  for (const run of [ingestAdmitad, ingestDcm]) {
    try {
      results.push(await run());
    } catch (error) {
      console.error("[affiliates] ingest failed", (error as Error).message);
      results.push({
        source: run.name,
        created: 0,
        updated: 0,
        deactivated: 0,
        skipped: [(error as Error).message],
      });
    }
  }

  const changed = results.some((r) => r.created > 0 || r.updated > 0 || r.deactivated > 0);
  if (changed) {
    invalidateCatalogCache();
    // Re-embed everything: imported partners are new text the semantic search
    // has never seen, and a partner missing from the vector index is only
    // findable by exact keyword.
    await syncProductEmbeddings().catch((error) =>
      console.error("[affiliates] embedding refresh failed", error),
    );
  }

  return results;
}
