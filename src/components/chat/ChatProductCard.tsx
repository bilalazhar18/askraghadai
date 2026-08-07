"use client";

import type { ChatProduct } from "@/lib/products/types";
import { useApp } from "@/components/providers/AppProviders";

/**
 * Affiliate partner card for chat — strictly text.
 *
 * This card used to lead with a photo, and fell back to the site's own logo
 * whenever a row had no Image_URL. Since most rows never had one, the result
 * was a wall of identical Raghad marks pretending to be product photos. The
 * client's instruction is unambiguous: no images and no image containers at
 * all, just the partner's name, a short description, and the buy button.
 *
 * Nothing here reads product.imageUrl. Keep it that way — the column still
 * exists in the database, and reintroducing a "just a small thumbnail" brings
 * the placeholder problem straight back.
 */
/** Shopping bag, for retail partners. */
function BagIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" />
      <path d="M3 6h18" />
      <path d="M16 10a4 4 0 0 1-8 0" />
    </svg>
  );
}

/** Calendar-style mark, for travel partners where the action is a booking. */
function BookingIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M16 3v4M8 3v4M3 11h18" />
    </svg>
  );
}

/** Signals the button leaves the site, next to the label. */
function ExternalIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-3.5 w-3.5 opacity-80" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

export function ChatProductCard({ product }: { product: ChatProduct }) {
  const { messages } = useApp();
  const href = product.affiliateUrl;
  const isTravel = product.category === "travel";
  const actionLabel = isTravel ? messages.products.bookNow : messages.products.shopNow;

  return (
    <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-[#ddd0b8] bg-white shadow-[0_1px_2px_rgba(31,82,64,0.06)] transition hover:border-[#c9a962] hover:shadow-[0_4px_14px_rgba(31,82,64,0.10)]">
      {/* A tinted strip so each result reads as its own object in a long
          reply, rather than as another paragraph of the answer. */}
      <div className="h-1 w-full bg-gradient-to-r from-[#c9a962] via-[#d9c188] to-[#c9a962]" />

      {/* The name is a title of its own, above the button.
          This is the layout the client asked to return to. It was removed
          earlier at his request and folded into the button text, which left
          the name competing with the action for one line and forced it to wrap
          on narrow cards. As a heading it can breathe, and the button goes
          back to saying only what it does.
          On a product card the heading is the PRODUCT and the shop is named
          underneath it, since that card stands for "look for this at that
          shop" rather than for the shop itself. */}
      <div className="px-4 pt-3">
        <h4 className="text-sm font-bold leading-snug text-[#24332c] break-words">{product.name}</h4>
        {product.storeName ? (
          <p className="mt-0.5 text-xs font-medium leading-snug text-[#4f5f56] break-words">{product.storeName}</p>
        ) : null}
        {product.price != null ? (
          <p className="mt-1 text-xs font-bold text-[#2c6e55]">{product.price} {product.currency}</p>
        ) : null}
      </div>

      {/* The action, and nothing else.
          The description and the discount code used to live here; the
          description repeated the answer above it and the coupon chip made a
          simple choice look busy. */}
      <div className="flex flex-1 flex-col justify-end p-4 pt-3">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={product.storeName ? `${actionLabel}: ${product.name} — ${product.storeName}` : `${actionLabel}: ${product.name}`}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#2c6e55] to-[#1f5240] px-4 py-2.5 text-sm font-bold text-white shadow-sm transition hover:from-[#2f7a5e] hover:to-[#24614b] hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#c9a962] active:translate-y-px"
          >
            <span className="shrink-0">{isTravel ? <BookingIcon /> : <BagIcon />}</span>
            <span className="min-w-0 text-center break-words">{actionLabel}</span>
            <span className="shrink-0">
              <ExternalIcon />
            </span>
          </a>
        ) : null}
      </div>
    </article>
  );
}
