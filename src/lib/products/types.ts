import type { Product } from "@prisma/client";
import { localizePartnerName } from "@/lib/i18n/partner-names";

/**
 * The Arabic name for a partner, resolved when the card is built rather than
 * trusted from the row.
 *
 * The stored nameAr is not a safe source on its own. Every partner had its
 * Arabic name overwritten with the English one within hours of it being set,
 * because the old sheet sync copied Item Name into both fields on every pull —
 * and even with that fixed, nameAr is one careless write away from being
 * English again. Resolving through the name map here means the Arabic site
 * cannot silently revert to English: the map lives in the repository.
 *
 * A genuinely Arabic stored name still wins, because that is either the
 * client's own override from the sheet's Item Name (AR) column or a generated
 * name already written back for him to edit.
 */
export function arabicName(product: { nameEn: string; nameAr: string }): string {
  if (/[؀-ۿ]/.test(product.nameAr)) return product.nameAr;
  return localizePartnerName(product.nameEn) ?? product.nameAr;
}

/**
 * What a chat card is allowed to show.
 *
 * There is deliberately no imageUrl here. The client's requirement is a
 * strictly text-only card, and the previous version of these cards fell back
 * to the site logo whenever a row had no photo — which was most of them.
 * Leaving the field off the type means a future change cannot quietly render
 * an image again without someone first re-adding it here on purpose.
 */
export type ChatProduct = {
  id: string;
  name: string;
  description?: string;
  price?: number;
  currency: string;
  affiliateUrl?: string;
  discountCode?: string;
  category: string;
  bundleId?: string;
  itemRole: string;
  /**
   * Set only on a card that stands for a named product rather than a store.
   *
   * When it is present, `name` is the product ("Dior Sauvage") and this is the
   * partner whose search the button opens ("Bloomingdale's"). The card then
   * shows the product as its heading, which is the one case where a heading
   * carries something the reply's text does not already say.
   */
  storeName?: string;
};

export function toChatProduct(product: Product, locale: "en" | "ar"): ChatProduct {
  return {
    id: product.id,
    name: locale === "ar" ? arabicName(product) : product.nameEn,
    // Falls back to the English description when there is no Arabic one.
    // The sheet has a single Description column, which the sync stores as the
    // English field, so every Arabic card was rendering with just a name and a
    // button — no description at all, on the site's primary language. An
    // English sentence is far better than an empty card, and the client's
    // card spec is name + short description + buy button.
    description:
      (locale === "ar" ? product.descriptionAr ?? product.descriptionEn : product.descriptionEn) ?? undefined,
    price: product.price ?? undefined,
    currency: product.currency,
    affiliateUrl: product.affiliateUrl ?? undefined,
    discountCode: product.discountCode ?? undefined,
    category: product.category,
    bundleId: product.bundleId ?? undefined,
    itemRole: product.itemRole,
  };
}
