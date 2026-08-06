import type { ReactNode } from "react";

/**
 * A run of Latin text: a letter, then anything that belongs to the same word
 * or name — digits, joining punctuation, and the spaces between such words.
 * "JustFashionNow", "The Luxury Closet", "Amazon (Perfumes)" and "MIV22" are
 * each one run.
 */
const LATIN_RUN = /[A-Za-z][A-Za-z0-9&'’./_-]*(?:[ ]+[A-Za-z0-9&'’./_-]*[A-Za-z0-9)][A-Za-z0-9&'’./_-]*)*\)?/g;

/**
 * Isolates Latin text so it cannot re-order the Arabic around it.
 *
 * Almost every answer on this site mixes scripts: the advice is Arabic and the
 * partner names, discount codes and category labels are Latin. Left to the
 * bidirectional algorithm, a Latin run at the start of a line decides the
 * direction of that whole line, and trailing punctuation attaches to the wrong
 * end — which is why Arabic replies showed store names and bullets on the
 * wrong side, with punctuation drifting between them.
 *
 * <bdi> is exactly the element for this: the browser lays the run out on its
 * own and treats it as a single neutral object inside the surrounding text. In
 * an English reply it changes nothing, so this applies to both languages.
 */
function isolateLatin(text: string, keyPrefix: string): ReactNode[] {
  if (!/[؀-ۿ]/.test(text)) return [text];

  const nodes: ReactNode[] = [];
  let last = 0;
  let i = 0;
  for (const match of text.matchAll(LATIN_RUN)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    nodes.push(<bdi key={`${keyPrefix}-bdi-${i++}`}>{match[0]}</bdi>);
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length > 0 ? nodes : [text];
}

/**
 * Resolves a bolded span to a partner's buy link, when it names one.
 *
 * The assistant writes every partner it recommends in bold, so this is what
 * turns "**Booking**" in the middle of a sentence into something the shopper
 * can click, rather than a label whose only route through is the card further
 * down the reply.
 */
export type PartnerLinkResolver = (boldText: string) => string | undefined;

function renderInline(
  text: string,
  keyPrefix: string,
  linkFor?: PartnerLinkResolver,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*([^*]+)\*\*|\*([^*]+)\*)/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      nodes.push(...isolateLatin(text.slice(last, match.index), `${keyPrefix}-t-${i}`));
    }
    if (match[2]) {
      const href = linkFor?.(match[2]);
      nodes.push(
        href ? (
          <a
            key={`${keyPrefix}-b-${i}`}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-bold text-[#1f5240] underline decoration-[#c9a962] decoration-1 underline-offset-2 transition hover:text-[#2c6e55] hover:decoration-[#2c6e55]"
          >
            {isolateLatin(match[2], `${keyPrefix}-b-${i}`)}
          </a>
        ) : (
          <strong key={`${keyPrefix}-b-${i}`} className="font-bold text-[#1f5240]">
            {isolateLatin(match[2], `${keyPrefix}-b-${i}`)}
          </strong>
        ),
      );
    } else if (match[3]) {
      nodes.push(
        <em key={`${keyPrefix}-i-${i}`} className="italic">
          {isolateLatin(match[3], `${keyPrefix}-i-${i}`)}
        </em>,
      );
    }
    last = match.index + match[0].length;
    i++;
  }

  if (last < text.length) {
    nodes.push(...isolateLatin(text.slice(last), `${keyPrefix}-t-end`));
  }

  return nodes.length > 0 ? nodes : [text];
}

/**
 * Core block builder, extracted from the exported component so a message
 * split into several chunks by inline product-card markers (see
 * ChatMessageContent) can carry its ordered-list count across chunks
 * instead of each chunk restarting its own <ol> at 1 — that restart is what
 * made numbered lists appear broken whenever a [[card:ID]] placeholder sat
 * between two numbered items (which the AI is instructed to do).
 */
/*
 * Note on direction: no element here sets dir="auto".
 *
 * It used to, and that was the cause of the misaligned Arabic. dir="auto"
 * decides an element's direction from its FIRST strong character, so an
 * Arabic list item that opens with a partner name — "JustFashionNow — مناسب
 * لتشكيلة الفساتين" — was typed as left-to-right, which flipped the whole line
 * and threw its bullet to the opposite margin from the bullets around it.
 * Every block now simply inherits the message's own direction, and Latin runs
 * inside it are isolated with <bdi> (see isolateLatin) so they read correctly
 * without steering the line.
 */
export function buildMarkdownBlocks(
  content: string,
  startOrderedAt: number = 1,
  /** Turns a bolded partner name into its buy link. See PartnerLinkResolver. */
  linkFor?: PartnerLinkResolver,
): { blocks: ReactNode[]; nextOrderedStart: number } {
  const lines = content.split("\n");
  const blocks: ReactNode[] = [];
  let listItems: ReactNode[] = [];
  let blockKey = 0;
  let orderedCounter = startOrderedAt;

  let orderedItems: ReactNode[][] = [];

  const flushBulletList = () => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={`list-${blockKey++}`} dir="auto" className="my-2 list-disc space-y-1.5 ps-5">
        {listItems}
      </ul>,
    );
    listItems = [];
  };

  const flushOrderedList = () => {
    if (orderedItems.length === 0) return;
    blocks.push(
      <ol
        key={`olist-${blockKey++}`}
               start={orderedCounter}
        className="my-2 list-decimal space-y-1.5 ps-5"
      >
        {orderedItems.map((itemContent, idx) => (
          <li key={`oli-${idx}`} dir="auto">
            {itemContent}
          </li>
        ))}
      </ol>,
    );
    orderedCounter += orderedItems.length;
    orderedItems = [];
  };

  const flushLists = () => {
    flushBulletList();
    flushOrderedList();
  };

  for (const line of lines) {
    // Strip invisible RTL/LTR mark characters the model sometimes inserts before
    // punctuation — left in place they make "- text" and "1. text" silently fail
    // to match the list patterns below.
    const trimmed = line.trim().replace(/[\u200E\u200F]/g, "");
    const heading = /^(#{1,3})\s+(.+)/.exec(trimmed);
    const bullet = /^[-*•]\s+(.+)/.exec(trimmed);
    // A numbered line is sometimes fully wrapped in bold by the model
    // ("**1. Title**" instead of "1. **Title**") — that never reached the
    // digit-first check below, so it displayed literally whatever number the
    // model happened to type instead of a real, auto-incrementing list.
    const boldNumbered = /^\*\*\d+\.\s+(.+?)\*\*\s*$/.exec(trimmed);
    const numbered = boldNumbered ? null : /^\d+\.\s+(.+)/.exec(trimmed);

    if (bullet) {
      // A bullet line immediately following a numbered item (no blank line/heading
      // in between) is that item's description, not a new standalone list —
      // otherwise flushing here would reset the ordered list and every step
      // would render as "1." instead of continuing 1, 2, 3...
      if (orderedItems.length > 0 && listItems.length === 0) {
        const lastIndex = orderedItems.length - 1;
        orderedItems[lastIndex] = [
          ...orderedItems[lastIndex],
          <span
            key={`oli-${lastIndex}-${orderedItems[lastIndex].length}`}
                       className="mt-0.5 block text-[0.925em] text-[#5c6b62]"
          >
            {renderInline(bullet[1], `oli-${lastIndex}-${orderedItems[lastIndex].length}`, linkFor)}
          </span>,
        ];
        continue;
      }
      flushOrderedList();
      listItems.push(
        <li key={`li-${listItems.length}`} dir="auto">
          {renderInline(bullet[1], `li-${listItems.length}`, linkFor)}
        </li>,
      );
      continue;
    }

    if (boldNumbered) {
      flushBulletList();
      orderedItems.push([
        <strong key={`oli-${orderedItems.length}-0`} dir="auto" className="font-bold text-[#1f5240]">
          {renderInline(boldNumbered[1], `oli-${orderedItems.length}`, linkFor)}
        </strong>,
      ]);
      continue;
    }

    if (numbered) {
      flushBulletList();
      orderedItems.push([
        <span key={`oli-${orderedItems.length}-0`} dir="auto">
          {renderInline(numbered[1], `oli-${orderedItems.length}`, linkFor)}
        </span>,
      ]);
      continue;
    }

    if (!trimmed) {
      // A blank line between a numbered item and the next one is normal loose-list
      // spacing from the AI's output — don't let it break the running count.
      if (orderedItems.length > 0 || listItems.length > 0) {
        continue;
      }
      blocks.push(<div key={`sp-${blockKey++}`} className="h-2.5" />);
      continue;
    }

    flushLists();

    if (heading) {
      const level = heading[1].length;
      const text = heading[2];
      const cls =
        level === 1
          ? "mt-3 mb-1.5 text-lg font-semibold text-[#1f5240]"
          : level === 2
            ? "mt-2.5 mb-1 text-base font-semibold text-[#1f5240]"
            : "mt-2 mb-1 text-[0.95rem] font-semibold text-[#24332c]";
      blocks.push(
        <p key={`h-${blockKey++}`} dir="auto" className={cls}>
          {renderInline(text, `h-${blockKey}`, linkFor)}
        </p>,
      );
      continue;
    }

    blocks.push(
      <p key={`p-${blockKey++}`} dir="auto" className="my-1.5 leading-relaxed">
        {renderInline(trimmed, `p-${blockKey}`, linkFor)}
      </p>,
    );
  }

  flushLists();
  return { blocks, nextOrderedStart: orderedCounter };
}

export function MarkdownContent({
  content,
  dir = "ltr",
  startOrderedAt = 1,
}: {
  content: string;
  dir?: "ltr" | "rtl";
  startOrderedAt?: number;
}) {
  const { blocks } = buildMarkdownBlocks(content, startOrderedAt);
  return (
    <div dir={dir} className="chat-message-body space-y-0.5">
      {blocks}
    </div>
  );
}
