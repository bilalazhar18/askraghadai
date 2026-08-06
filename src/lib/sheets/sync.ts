import { prisma } from "@/lib/db/prisma";
import {
  getSheetsClient,
  getSheetId,
  PRODUCT_SHEET_RANGE,
  PRODUCT_SHEET_HEADER_RANGE,
  PRODUCT_SHEET_TAB,
} from "./client";
import { sheetCategoryToId, idToSheetCategory } from "./category-map";
import { invalidateCatalogCache } from "@/lib/products/catalog-cache";
import { syncProductEmbeddings } from "@/lib/products/vector-index";

/**
 * The client owns and edits the product sheet, so its exact column layout is
 * not something this code can assume. Columns are matched by header NAME
 * instead of position — see buildColumnMap below for why that matters.
 */
type FieldKey =
  | "category"
  | "subcategory"
  | "itemNameAr"
  | "itemName"
  | "description"
  | "descriptionAr"
  | "price"
  | "currency"
  | "imageUrl"
  | "affiliateLink"
  | "discountCode"
  | "active"
  | "targetCountry"
  | "keywords"
  | "bundleId"
  | "itemRole"
  | "dbId";

/**
 * Accepted header spellings per field, most specific first. Matching is done
 * on a normalized form (lowercased, non-alphanumerics stripped), so
 * "Item_Name", "Item Name" and "itemname" are all equivalent.
 */
const FIELD_ALIASES: Record<FieldKey, string[]> = {
  category: ["category"],
  subcategory: ["subcategory"],
  // Arabic store name, and the reason it sits ABOVE itemName: the loose second
  // pass matches by substring, and "itemnamear" contains "itemname", so if
  // itemName were resolved first it would happily claim the Arabic column.
  //
  // Optional. Blank means "keep whatever name the partner already has", which
  // is how the generated Arabic names survive a sync — see toData below. The
  // header has to be written in Latin script ("Item Name (AR)"); an all-Arabic
  // header normalizes to an empty string and can never match.
  itemNameAr: ["itemnamear", "namear", "arabicname", "arabicitemname", "storenamear"],
  itemName: ["itemname", "productname", "storename", "name", "item", "product", "store"],
  description: ["description", "desc", "details", "highlights"],
  // Arabic copy for the cards, added at the client's request. Optional: a
  // blank cell simply falls back to the English description, which is what
  // every row does today.
  descriptionAr: ["descriptionar", "arabicdescription", "descar", "arabicdesc"],
  price: ["pricerange", "price"],
  currency: ["currency"],
  imageUrl: ["imageurl", "image", "photo", "picture"],
  affiliateLink: ["affiliatelink", "affiliateurl", "affiliate", "offerlink", "buylink", "booklink", "link", "url"],
  discountCode: ["discountcode", "discount", "coupon", "promocode", "promo"],
  active: ["active", "isactive", "enabled", "status"],
  targetCountry: ["targetcountry", "targetcountries", "countries", "country", "region"],
  keywords: ["keywordstags", "keywords", "tags", "keyword", "tag"],
  bundleId: ["bundleid", "bundle"],
  itemRole: ["itemrole", "role"],
  dbId: ["dbid", "databaseid", "recordid"],
};

/** Fields the sync cannot meaningfully run without. */
const REQUIRED_FIELDS: FieldKey[] = ["category", "itemName"];

type ColumnMap = Partial<Record<FieldKey, number>>;

function normalizeHeader(text: string): string {
  return String(text ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function columnLetter(index: number): string {
  let n = index;
  let letters = "";
  while (n >= 0) {
    letters = String.fromCharCode((n % 26) + 65) + letters;
    n = Math.floor(n / 26) - 1;
  }
  return letters;
}

/**
 * Resolves each logical field to a column index using the sheet's own header
 * row.
 *
 * Two passes, so a precise header always wins over a loose one: an exact
 * alias match claims its column first, and only then do the remaining fields
 * fall back to substring matching over the columns nobody claimed. That
 * ordering is what lets a sheet whose headers read "Affiliate_Link" and
 * "Affiliate_Link active" (as the live one does) resolve affiliateLink to the
 * former and active to the latter, rather than both grabbing the same column.
 */
export function buildColumnMap(header: string[]): ColumnMap {
  const normalized = header.map(normalizeHeader);
  const claimed = new Set<number>();
  const map: ColumnMap = {};

  const claim = (field: FieldKey, index: number) => {
    map[field] = index;
    claimed.add(index);
  };

  const fields = Object.keys(FIELD_ALIASES) as FieldKey[];

  for (const field of fields) {
    for (const alias of FIELD_ALIASES[field]) {
      const index = normalized.findIndex((h, i) => h === alias && !claimed.has(i));
      if (index !== -1) {
        claim(field, index);
        break;
      }
    }
  }

  for (const field of fields) {
    if (map[field] !== undefined) continue;
    for (const alias of FIELD_ALIASES[field]) {
      const index = normalized.findIndex((h, i) => h.length > 0 && h.includes(alias) && !claimed.has(i));
      if (index !== -1) {
        claim(field, index);
        break;
      }
    }
  }

  const missing = REQUIRED_FIELDS.filter((f) => map[f] === undefined);
  if (missing.length > 0) {
    throw new Error(
      `Google Sheet is missing required column(s): ${missing.join(", ")}. Found headers: ${header.filter(Boolean).join(" | ")}`,
    );
  }

  return map;
}

type SheetRow = {
  rowNumber: number; // 1-indexed sheet row, for writing back
  raw: string[];
  category: string;
  subcategory: string;
  itemName: string;
  itemNameAr: string;
  description: string;
  descriptionAr: string;
  price: string;
  currency: string;
  imageUrl: string;
  affiliateLink: string;
  discountCode: string;
  active: string;
  targetCountry: string;
  keywords: string;
  bundleId: string;
  itemRole: string;
  dbId: string;
};

function cell(row: string[], index: number | undefined): string {
  if (index === undefined) return "";
  return String(row[index] ?? "").trim();
}

/**
 * Reads the sheet rows, carrying a category down over blank cells.
 *
 * The client groups the sheet visually: the category is typed once and the
 * rows underneath it are left empty, the way a merged cell reads to a person.
 * Taken literally those rows have no category at all, which used to send them
 * to `sheetCategoryToId("")` and file them under an invented slug — so a
 * store sitting under "Complete Fashion & Style" became unreachable from the
 * fashion category. Each blank inherits the last category actually written
 * above it, which is what the sheet means to a reader.
 *
 * Subcategory is deliberately NOT carried down. It names what one specific
 * partner sells, so inheriting it would label a perfume shop "Men's Mashlahs
 * & Tradition" and actively mislead the search; a blank subcategory simply
 * means the row has none, and matching falls back to its tags and name.
 */
export function parseRows(values: string[][], map: ColumnMap): SheetRow[] {
  const rows: SheetRow[] = [];
  let lastCategory = "";
  values.forEach((row, idx) => {
    const itemName = cell(row, map.itemName);
    if (!itemName) return; // skip blank rows
    const writtenCategory = cell(row, map.category);
    if (writtenCategory) lastCategory = writtenCategory;
    rows.push({
      rowNumber: idx + 2, // range starts at row 2 (row 1 is header)
      raw: row,
      itemName,
      itemNameAr: cell(row, map.itemNameAr),
      category: writtenCategory || lastCategory,
      subcategory: cell(row, map.subcategory),
      description: cell(row, map.description),
      descriptionAr: cell(row, map.descriptionAr),
      price: cell(row, map.price),
      currency: cell(row, map.currency),
      imageUrl: cell(row, map.imageUrl),
      affiliateLink: cell(row, map.affiliateLink),
      discountCode: cell(row, map.discountCode),
      active: cell(row, map.active),
      targetCountry: cell(row, map.targetCountry),
      keywords: cell(row, map.keywords),
      bundleId: cell(row, map.bundleId),
      itemRole: cell(row, map.itemRole),
      dbId: cell(row, map.dbId),
    });
  });
  return rows;
}

function parsePrice(raw: string): number | null {
  // The live sheet's column is "Price_Range", which can hold things like
  // "100-200". Storing the lower bound as an exact price would render a
  // confidently wrong figure on the product card, so ranges are left unset.
  if (/\d\s*[-–—]\s*\d/.test(raw)) return null;
  const match = raw.match(/[\d.]+/);
  if (!match) return null;
  const n = Number(match[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Only a real http(s) address becomes a buy link. Anything else in the
 * Affiliate_Link cell is rejected, because whatever it is, it cannot work as
 * a destination — the card would render a Buy Now button that goes nowhere.
 * This has caught a boolean from a column-mapping slip ("TRUE") and discount
 * codes typed into the wrong column ("Discount Code: NM408").
 */
function parseAffiliateUrl(raw: string): string | null {
  if (!raw) return null;
  return /^https?:\/\//i.test(raw.trim()) ? raw.trim() : null;
}

/**
 * Recovers a discount code that was typed into the Affiliate_Link column
 * instead of Discount_Code, so rejecting the bad link doesn't also throw away
 * a code the client negotiated. Only used when Discount_Code itself is empty.
 */
function extractDiscountCode(raw: string): string | null {
  if (!raw || /^https?:\/\//i.test(raw.trim())) return null;
  const labelled = raw.match(/(?:discount|promo|coupon)\s*code\s*[:\-]?\s*([A-Za-z0-9_-]{3,})/i);
  if (labelled) return labelled[1];
  // A bare token that looks like a code (no spaces, mixed alphanumerics).
  const bare = raw.trim();
  if (/^[A-Za-z0-9_-]{3,20}$/.test(bare) && /\d/.test(bare) && !/^(true|false|yes|no)$/i.test(bare)) {
    return bare;
  }
  return null;
}

function parseActive(raw: string): boolean {
  const v = raw.trim().toLowerCase();
  if (v === "false" || v === "no" || v === "inactive") return false;
  return true; // blank/unset defaults to active
}

function parseItemRole(raw: string): string {
  const v = raw.trim().toLowerCase();
  return v === "complementary" ? "complementary" : "main";
}

async function loadSheet() {
  const sheets = getSheetsClient();
  const spreadsheetId = getSheetId();

  const [headerRes, bodyRes] = await Promise.all([
    sheets.spreadsheets.values.get({ spreadsheetId, range: PRODUCT_SHEET_HEADER_RANGE }),
    sheets.spreadsheets.values.get({ spreadsheetId, range: PRODUCT_SHEET_RANGE }),
  ]);

  const header = (headerRes.data.values?.[0] ?? []) as string[];
  const map = buildColumnMap(header);
  const rows = parseRows((bodyRes.data.values ?? []) as string[][], map);

  return { sheets, spreadsheetId, header, map, rows };
}

/**
 * Pulls all rows from the Google Sheet into the database. Rows with a DB_ID
 * already filled in are updated in place; new rows are created, and their
 * generated id is written back into the sheet's DB_ID column so future syncs
 * stay linked even if the client reorders rows.
 */
export async function pullProductsFromSheet() {
  const { sheets, spreadsheetId, map, rows } = await loadSheet();

  // Batch-fetch which of the sheet's DB_IDs actually still exist, instead of
  // one findUnique per row — this was the main cost of a ~90s sync for 90 rows.
  const candidateIds = rows.map((r) => r.dbId).filter(Boolean);
  const existingIds = new Set(
    candidateIds.length > 0
      ? (
          await prisma.product.findMany({
            where: { id: { in: candidateIds } },
            select: { id: true },
          })
        ).map((p) => p.id)
      : [],
  );

  let created = 0;
  let updated = 0;
  const idWrites: { row: number; id: string }[] = [];
  const syncedIds: string[] = [];

  const toData = (row: SheetRow) => ({
    category: sheetCategoryToId(row.category),
    subcategory: row.subcategory || null,
    nameEn: row.itemName,
    // nameAr is deliberately NOT set here. It used to be assigned row.itemName
    // — the English name — on every sync, which is why all 277 partners showed
    // in English on the Arabic site: each pull overwrote the Arabic name with
    // the sheet's English one. It is now written only when the sheet actually
    // carries an Arabic name (see the create/update calls below), so a blank
    // cell leaves the existing Arabic name alone.
    descriptionEn: row.description || null,
    descriptionAr: row.descriptionAr || null,
    // Image_URL is deliberately not read, and the column has now been deleted
    // from the sheet at the client's request — the cards are text-only, and
    // the 34 URLs it held were stock photos rather than the partners' own
    // images, which is what made the cards look broken in the first place.
    // The alias stays in FIELD_ALIASES so that if an image column is ever
    // added back the sync maps it harmlessly instead of misreading a
    // neighbouring column; nothing here consumes it either way.
    price: parsePrice(row.price),
    currency: row.currency || "SAR",
    affiliateUrl: parseAffiliateUrl(row.affiliateLink),
    discountCode: row.discountCode || extractDiscountCode(row.affiliateLink),
    targetCountries: row.targetCountry || null,
    tags: row.keywords || null,
    bundleId: row.bundleId || null,
    itemRole: parseItemRole(row.itemRole),
    active: parseActive(row.active),
  });

  // Chunked so only CHUNK_SIZE queries are ever in flight at once (each chunk's
  // Prisma calls are only created — and so only dispatched — inside the loop
  // iteration that awaits them), rather than firing all ~90 writes at once.
  const CHUNK_SIZE = 10;
  for (let i = 0; i < rows.length; i += CHUNK_SIZE) {
    const chunk = rows.slice(i, i + CHUNK_SIZE);
    await Promise.all(
      chunk.map(async (row) => {
        const data = toData(row);
        if (row.dbId && existingIds.has(row.dbId)) {
          updated++;
          syncedIds.push(row.dbId);
          // An Arabic name in the sheet is an override and wins; a blank cell
          // leaves the stored Arabic name untouched.
          await prisma.product.update({
            where: { id: row.dbId },
            data: row.itemNameAr ? { ...data, nameAr: row.itemNameAr } : data,
          });
          return;
        }
        created++;
        // A brand new row has no stored Arabic name to protect, so the English
        // name is the only sensible placeholder until it is generated.
        const product = await prisma.product.create({ data: { ...data, nameAr: row.itemNameAr || row.itemName } });
        syncedIds.push(product.id);
        idWrites.push({ row: row.rowNumber, id: product.id });
      }),
    );
  }

  // Without a DB_ID column there is nowhere to record the link back to each
  // database row, which would make every future sync re-create everything.
  // Surface that instead of silently duplicating the catalog on each run.
  if (idWrites.length > 0 && map.dbId === undefined) {
    console.warn(
      "[sheets] No DB_ID column found in the product sheet — newly created products cannot be linked back, and the next sync will create duplicates. Add a 'DB_ID' column to the sheet.",
    );
  }

  if (idWrites.length > 0 && map.dbId !== undefined) {
    const letter = columnLetter(map.dbId);
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: {
        valueInputOption: "RAW",
        data: idWrites.map((w) => ({
          range: `${PRODUCT_SHEET_TAB}!${letter}${w.row}`,
          values: [[w.id]],
        })),
      },
    });
  }

  // Rows the client deleted from the sheet used to live on in the database
  // forever: the pull only ever created or updated, so anything no longer in
  // the sheet stayed active and kept being recommended. That is how 61 stores
  // the client had removed — plus 37 duplicate names left over from the
  // pre-sheet seed scripts — were still reachable by the assistant.
  //
  // Deactivated rather than deleted: the row may carry a discount code or a
  // negotiated link the client wants back, and re-adding it to the sheet
  // reactivates it on the next pull. Two guards keep an unlucky sync from
  // emptying the catalog: a sheet that read back empty, or a sheet with no
  // DB_ID column to anchor to, retires nothing at all.
  // Scoped to source "sheet". The catalog now also holds partners imported
  // from the affiliate networks, and those are never listed in the sheet — so
  // an unscoped "retire everything the sheet does not mention" switched off
  // every Admitad and DCMnetwork partner on the first sync after an import
  // (52 of them), silently undoing the whole integration. The sheet is
  // authoritative over the rows it owns, and only those.
  let deactivated = 0;
  if (rows.length > 0 && map.dbId !== undefined) {
    deactivated = (
      await prisma.product.updateMany({
        where: { active: true, source: "sheet", id: { notIn: syncedIds } },
        data: { active: false },
      })
    ).count;
  }

  // The sheet is the source of truth for the assistant, so the two things
  // derived from it are refreshed in the same operation: the cached catalog
  // the chat search reads, and the semantic index it ranks with. Doing this
  // here means an admin pressing Sync never has to remember a second step —
  // and a partner edited in the sheet is searchable by its new wording
  // immediately, not at the next deploy.
  invalidateCatalogCache();
  const embedding = await syncProductEmbeddings().catch((error) => {
    console.error("[sheets] embedding refresh failed", error);
    return { embedded: 0, skipped: 0, removed: 0, ok: false, error: "embedding refresh failed" };
  });

  return {
    created,
    updated,
    deactivated,
    total: rows.length,
    linkedBack: map.dbId !== undefined,
    embedded: embedding.embedded,
    embeddingError: embedding.ok ? undefined : embedding.error,
  };
}

/**
 * Turns specific products on or off in both places at once.
 *
 * The sheet is the source of truth for the Active column, and a blank cell
 * parses as active — so flipping `active` in the database alone is undone by
 * the very next pull. This writes the matching sheet cells too, but only the
 * Active column of the affected rows, unlike pushProductsToSheet which
 * rewrites every managed column of every row and would discard sheet edits
 * made since the last sync.
 *
 * Rows are matched by DB_ID, so a product created in the admin panel and never
 * linked to a sheet row is updated in the database only; those are reported
 * back as `unlinked` rather than failing silently.
 */
export async function setProductsActive(ids: string[], active: boolean) {
  if (ids.length === 0) return { updated: 0, sheetRowsWritten: 0, unlinked: [] as string[] };

  const updated = (await prisma.product.updateMany({ where: { id: { in: ids } }, data: { active } })).count;
  invalidateCatalogCache();

  const { sheets, spreadsheetId, map, rows } = await loadSheet();
  if (map.active === undefined || map.dbId === undefined) {
    // No Active or DB_ID column to anchor to — the database is still correct,
    // but a later pull may flip these back, so say so instead of pretending.
    return { updated, sheetRowsWritten: 0, unlinked: ids };
  }

  const letter = columnLetter(map.active);
  const rowByDbId = new Map(rows.filter((r) => r.dbId).map((r) => [r.dbId, r]));
  const data = ids
    .map((id) => rowByDbId.get(id))
    .filter((row): row is SheetRow => Boolean(row))
    .map((row) => ({
      range: `${PRODUCT_SHEET_TAB}!${letter}${row.rowNumber}`,
      values: [[active ? "TRUE" : "FALSE"]],
    }));

  if (data.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "RAW", data },
    });
  }

  return {
    updated,
    sheetRowsWritten: data.length,
    unlinked: ids.filter((id) => !rowByDbId.has(id)),
  };
}

/**
 * Pushes database products back to the sheet: products already linked to a
 * sheet row (by DB_ID) get that row's cells refreshed; products with no
 * linked row (e.g. created directly in the admin panel) are appended as new
 * rows.
 */
/**
 * Writes the database back over the rows the sheet already has.
 *
 * It used to APPEND anything the sheet did not contain, and that inverted the
 * one rule this project is built on — the sheet is the authority. The loop it
 * created: the client deletes a duplicate row, the background sync correctly
 * switches that product off in the database, someone presses this button, and
 * the row reappears in their sheet carrying FALSE in Active because that is
 * what the database now says. Deleted rows came back wearing the mark of
 * their own deletion. It also wrote every API-imported partner into the sheet
 * as a new row, so a catalog the client curates by hand filled up with
 * Admitad and DCMnetwork entries they never added.
 *
 * Now it only updates rows that already exist and are still linked by DB_ID.
 * A product with no row in the sheet is left alone: if it is not there, the
 * client either never added it or deliberately removed it, and neither is an
 * invitation to write it back.
 */
export async function pushProductsToSheet() {
  const { sheets, spreadsheetId, header, map, rows } = await loadSheet();
  const rowByDbId = new Map(rows.filter((r) => r.dbId).map((r) => [r.dbId, r]));

  // Only rows the sheet still lists. Ordering is irrelevant now that nothing
  // is appended, but kept stable for predictable batch ranges.
  const products = (
    await prisma.product.findMany({ orderBy: { createdAt: "asc" } })
  ).filter((p) => rowByDbId.has(p.id));

  const width = Math.max(header.length, ...Object.values(map).map((i) => (i ?? -1) + 1));
  const lastLetter = columnLetter(width - 1);

  const updates: { range: string; values: string[][] }[] = [];

  for (const p of products) {
    const existingRow = rowByDbId.get(p.id);

    // Start from whatever is already in the row so any column this sync
    // doesn't manage (client-added notes, formulas, etc.) survives the write
    // instead of being blanked out.
    const values: string[] = Array.from({ length: width }, (_, i) => String(existingRow?.raw?.[i] ?? ""));

    const set = (field: FieldKey, value: string) => {
      const index = map[field];
      if (index !== undefined) values[index] = value;
    };

    set("category", idToSheetCategory(p.category));
    set("subcategory", p.subcategory ?? "");
    set("itemName", p.nameEn);
    // Writes the Arabic name back so the client can see what was generated and
    // correct any of it in the sheet. Silently does nothing until an "Item Name
    // (AR)" column exists, like every other unmapped field.
    set("itemNameAr", p.nameAr === p.nameEn ? "" : p.nameAr);
    set("description", p.descriptionEn ?? "");
    set("descriptionAr", p.descriptionAr ?? "");
    set("price", p.price != null ? String(p.price) : "");
    set("currency", p.currency ?? "");
    set("imageUrl", p.imageUrl ?? "");
    set("affiliateLink", p.affiliateUrl ?? "");
    set("discountCode", p.discountCode ?? "");
    set("active", p.active ? "TRUE" : "FALSE");
    set("targetCountry", p.targetCountries ?? "");
    set("keywords", p.tags ?? "");
    set("bundleId", p.bundleId ?? "");
    set("itemRole", p.itemRole === "complementary" ? "Complementary" : "Main");
    set("dbId", p.id);

    // Guaranteed present: the product list was filtered to rows the sheet
    // still has. Nothing is ever appended — see the note on this function.
    if (existingRow) {
      updates.push({
        range: `${PRODUCT_SHEET_TAB}!A${existingRow.rowNumber}:${lastLetter}${existingRow.rowNumber}`,
        values: [values],
      });
    }
  }

  if (updates.length > 0) {
    await sheets.spreadsheets.values.batchUpdate({
      spreadsheetId,
      requestBody: { valueInputOption: "RAW", data: updates },
    });
  }

  return { updated: updates.length, appended: 0, total: products.length };
}
