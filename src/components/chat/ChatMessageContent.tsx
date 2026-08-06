"use client";

import Link from "next/link";
import { CATEGORIES } from "@/lib/categories";
import { buildMarkdownBlocks } from "@/lib/markdown/render";
import { ChatProductCard } from "@/components/chat/ChatProductCard";
import type { ChatProduct } from "@/lib/products/types";

/**
 * Comparable form of a partner name. Mirrors the server's own normalisation
 * (see normalizePartnerName in the chat route): case and punctuation carry no
 * meaning, and the assistant writes "Amazon (Perfumes)" and "Amazon Perfumes"
 * interchangeably.
 */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, " ").trim();
}

type Segment =
  | { type: "text"; value: string }
  | { type: "link"; label: string; href: string }
  | { type: "cards"; mode: "card" | "bundle"; ids: string[] };

function parseSegments(content: string): Segment[] {
  // The id list is matched as "anything that is not a closing bracket" rather
  // than as a strict id pattern.
  //
  // A strict pattern is why raw markers appeared as text in the chat: the
  // assistant occasionally emits a malformed list — a stray character, an
  // ellipsis where it truncated, a full stop — and one bad character made the
  // WHOLE marker fail to match, so instead of a card the shopper read
  // "[[card:cmsd5arjx0001n5pw5xz4tbxc,c_mrxou...]]" in the middle of the
  // answer. Matching loosely and validating the ids afterwards means a
  // malformed marker degrades to a missing card, never to visible code.
  const combined =
    /\[\[(card|bundle):([^\]]*)\]\]|\[([^\]]+)\]\((https?:\/\/[^)]+)\)|(https?:\/\/[^\s<>"{}|\\^`\[\]]+)/gi;
  const segments: Segment[] = [];
  let lastIndex = 0;

  for (const match of content.matchAll(combined)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ type: "text", value: content.slice(lastIndex, index) });
    }
    if (match[1]) {
      const ids = (match[2] ?? "")
        .split(",")
        // The tilde is part of an id, not punctuation to be scrubbed.
        //
        // A product card is carried under "<partnerId>~p0", and this filter
        // predates that: it stripped the tilde, leaving an id that matched no
        // product, so every product card was silently dropped between the API
        // and the screen. The reply named the product and the card never
        // appeared — invisible in the JSON, visible the moment you look at the
        // page.
        .map((id) => id.trim().replace(/[^\w~-]/g, ""))
        .filter((id) => id.length >= 8);
      segments.push({ type: "cards", mode: match[1] as "card" | "bundle", ids });
    } else if (match[3] && match[4]) {
      segments.push({ type: "link", label: match[3], href: match[4] });
    } else if (match[5]) {
      const href = match[5];
      let label = href;
      try {
        label = new URL(href).hostname.replace(/^www\./, "");
      } catch {
        // keep href as label
      }
      segments.push({ type: "link", label, href });
    }
    lastIndex = index + match[0].length;
  }

  if (lastIndex < content.length) {
    segments.push({ type: "text", value: content.slice(lastIndex) });
  }

  // Last line of defence. Anything still wrapped in [[ ]] after parsing is
  // internal syntax the shopper must never see — an unterminated marker, a
  // token the assistant invented, or a form nobody anticipated. Removing it
  // here means no future change to the marker vocabulary can leak code into
  // the chat.
  for (const segment of segments) {
    if (segment.type === "text") {
      segment.value = segment.value.replace(/\[\[[^\]]*\]?\]?/g, "");
    }
  }

  return segments.length > 0 ? segments : [{ type: "text", value: content }];
}

/**
 * Every partner the reply referenced, as one grid.
 *
 * The assistant writes a placeholder per item, so a basket used to arrive as
 * several separate grids stacked with gaps between them — the dress in one
 * block, the bag in another — which reads as three unrelated answers rather
 * than one set. Merging them puts the whole basket in a single group under
 * the advice, which is how the client asked for sets to be presented.
 *
 * Order follows the order the ids were written, so the cards line up with the
 * order the pieces were described.
 */
function CardGroup({
  ids,
  productMap,
}: {
  ids: string[];
  productMap: Map<string, ChatProduct>;
}) {
  // The assistant may search more than once for related things ("clutch",
  // then "handbag") and get the same partner back each time, then place a
  // placeholder for both — which rendered the identical card twice.
  const seen = new Set<string>();
  const products = ids
    .map((id) => productMap.get(id))
    .filter((p): p is ChatProduct => Boolean(p))
    .filter((p) => {
      if (seen.has(p.id)) return false;
      seen.add(p.id);
      return true;
    });
  if (products.length === 0) return null;

  // One plain card style for everything, including [[bundle:...]].
  //
  // The bundle card added checkboxes and a running total, which only makes
  // sense for a genuine set. The assistant reached for it on ordinary
  // alternatives too — three dress shops arrived as a "buy this set" cart —
  // and the total is dead weight regardless, because the sheet's Price column
  // is empty so it can never show a figure. A uniform, simple card is what
  // the client asked for and what the data supports.

  return (
    <div className="mt-3 grid gap-3 sm:grid-cols-2">
      {products.map((p) => (
        <ChatProductCard key={p.id} product={p} />
      ))}
    </div>
  );
}

export function ChatMessageContent({
  content,
  linkLabel,
  dir,
  products = [],
}: {
  content: string;
  linkLabel: string;
  dir: "ltr" | "rtl";
  products?: ChatProduct[];
}) {
  const segments = parseSegments(content);
  const productMap = new Map(products.map((p) => [p.id, p]));

  // Every partner the assistant names in bold becomes a link to that partner.
  //
  // The cards below the reply were previously the only way through, so a
  // shopper reading "Booking is best if flexible cancellation matters" had to
  // hunt for the matching card to act on it. The name itself is now the link.
  //
  // Matching is deliberately strict about short names, for the same reason the
  // server-side card net is: three partners are ordinary words — "Trip",
  // "Lord", "Kiwi" — and a bolded "**Trip to Dubai**" must not become a link to
  // a flight-booking site just because the sentence used the word. Only names
  // of five characters or more may match as part of a longer span, and then
  // only on whole-word boundaries.
  const linkFor = (boldText: string): string | undefined => {
    const span = normalizeName(boldText);
    if (!span) return undefined;
    for (const product of products) {
      if (!product.affiliateUrl || !product.name) continue;
      const name = normalizeName(product.name);
      if (!name) continue;
      if (span === name) return product.affiliateUrl;
      if (name.length >= 5 && ` ${span} `.includes(` ${name} `)) return product.affiliateUrl;
    }
    return undefined;
  };

  // Cards are lifted out of the text and shown after it.
  //
  // The assistant writes each card where it mentions that partner, which broke
  // the answer into fragments interrupted by card grids. Collecting them into
  // one group keeps the written advice reading as a single piece, with every
  // store card gathered underneath it — the client's preferred order: read the
  // recommendation first, then choose where to buy.
  const cardSegments = segments.filter((s): s is Extract<Segment, { type: "cards" }> => s.type === "cards");
  const bodySegments = segments.filter((s) => s.type !== "cards");

  // Ids in the order they were written across every placeholder, so one
  // grouped grid can render them all beneath the reply.
  const cardIds = cardSegments.flatMap((seg) => seg.ids);

  // A [[card:ID]] marker splits one logical numbered list into several text
  // segments — each is rendered independently, so the list counter has to be
  // threaded through them, otherwise every segment after the first marker
  // restarts its own <ol> at 1.
  //
  // Resolved in a plain loop before the JSX rather than by mutating a counter
  // inside .map(): a render callback that writes to a variable declared
  // outside it re-runs against a stale value on any re-render.
  type RenderedSegment =
    | { type: "blocks"; blocks: ReturnType<typeof buildMarkdownBlocks>["blocks"] }
    | Extract<Segment, { type: "link" }>;

  const renderedBody: RenderedSegment[] = [];
  let orderedStart = 1;
  for (const seg of bodySegments) {
    if (seg.type === "text") {
      const { blocks, nextOrderedStart } = buildMarkdownBlocks(seg.value, orderedStart, linkFor);
      orderedStart = nextOrderedStart;
      renderedBody.push({ type: "blocks", blocks });
    } else if (seg.type === "link") {
      renderedBody.push(seg);
    }
  }

  return (
    <div className="chat-message-body space-y-2" dir={dir}>
      {renderedBody.map((seg, i) =>
        seg.type === "blocks" ? (
          <div key={i} dir={dir} className="chat-message-body space-y-0.5">
            {seg.blocks}
          </div>
        ) : (
          <a
            key={i}
            href={seg.href}
            target="_blank"
            rel="noopener noreferrer"
            className="mx-0.5 inline-flex items-center rounded-full bg-gradient-to-b from-[#2c6e55] to-[#1f5240] px-3 py-0.5 text-xs font-medium text-white hover:opacity-90"
          >
            {seg.label || linkLabel}
          </a>
        ),
      )}

      <CardGroup ids={cardIds} productMap={productMap} />
    </div>
  );
}

export function CategorySuggestions({
  locale,
  title,
}: {
  locale: "en" | "ar";
  title: string;
}) {
  return (
    <div className="mt-3">
      <p className="mb-2 text-xs text-[#7a8b82]">{title}</p>
      <div className="flex flex-wrap gap-2">
        {CATEGORIES.map((cat) => (
          <Link
            key={cat.id}
            href={`/chat?category=${cat.id}`}
            className="rounded-full border border-[#d4c4a0]/60 bg-[#faf6ef] px-3 py-1 text-xs text-[#2c6e55] transition hover:bg-[#c9a962]/15"
          >
            {locale === "ar" ? cat.nameAr : cat.nameEn}
          </Link>
        ))}
      </div>
    </div>
  );
}
