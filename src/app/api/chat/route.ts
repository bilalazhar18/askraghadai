import { NextResponse } from "next/server";
import { expandQueryForRetrieval } from "@/lib/rag/dialect";
import { getActiveIndexedChunks } from "@/lib/rag/store";
import {
  detectImageSearchTerms,
  generateAnswerWithTools,
  isOpenAIConfigured,
  retrieveChunks,
} from "@/lib/rag/openai-rag";
import type { IndexedChunk, ToolProductMatch } from "@/lib/rag/openai-rag";
import { findBundleForItems, findProductsForItem, getProductsForChat } from "@/lib/products/store";
import { resolveProductCategory } from "@/lib/products/intent";
import { getSetComponents } from "@/lib/products/cross-sell";
import { parseBudget } from "@/lib/products/budget";
import { buildCacheKey, getCachedReply, setCachedReply } from "@/lib/chat/response-cache";
import { getFlightQuotes, resolveCity, isTravelpayoutsConfigured } from "@/lib/affiliates/travelpayouts";
import { buildProductSearchUrl } from "@/lib/affiliates/deeplink";
import { detectCountry } from "@/lib/region/detect";
import { arabicName, toChatProduct } from "@/lib/products/types";
import type { ChatProduct } from "@/lib/products/types";
import {
  getCategoryFallbackMessage,
  stripRawUrls,
} from "@/lib/chat/fallback";
import { prepareChatDisplayText } from "@/lib/text/normalize";
import { getSession } from "@/lib/auth/session";
import { findUserById } from "@/lib/auth/user-store";
import type { ShopperPreferences } from "@/lib/auth/preferences";
import { persistChatExchange } from "@/lib/chat/persist";

export const maxDuration = 60;

// A real question is never this long. Without a cap the whole body is
// forwarded to OpenAI and re-sent on every tool-calling round, so a single
// oversized request could burn a large amount of credit (an 80,000-character
// query was accepted before this limit existed).
const MAX_QUERY_CHARS = 2000;
// Images are billed by size on vision calls; refuse anything beyond a normal
// phone photo rather than paying for it.
const MAX_IMAGE_CHARS = 1_500_000; // ~1MB after base64 encoding

/**
 * Comparable form of a partner name: case and punctuation carry no meaning
 * here, and the assistant writes "Amazon (Perfumes)" and "Amazon Perfumes"
 * interchangeably.
 */
function normalizePartnerName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9؀-ۿ]+/g, " ").trim();
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const query = String(body.query ?? "").trim().slice(0, MAX_QUERY_CHARS);
    const locale = body.locale === "ar" ? "ar" : "en";
    const category = body.category ? String(body.category) : undefined;
    const rawImage = typeof body.image === "string" && body.image.startsWith("data:image")
      ? body.image
      : undefined;
    const image = rawImage && rawImage.length <= MAX_IMAGE_CHARS ? rawImage : undefined;
    type HistoryTurn = { role: "user" | "assistant"; content: string };
    const rawHistory: unknown[] = Array.isArray(body.history) ? body.history : [];
    const history: HistoryTurn[] = rawHistory
      .filter((m): m is { role: string; content: string } =>
        Boolean(m) && typeof m === "object" && "role" in (m as object) && "content" in (m as object),
      )
      .map((m): HistoryTurn => ({
        role: m.role === "user" ? "user" : "assistant",
        // 1200 rather than 4000: the whole history is re-sent on every model
        // call and again on every tool-loop iteration, so a long thread was
        // multiplying the bill. An assistant turn is mostly its card markers
        // and a partner list, and the tail of one adds nothing the next answer
        // needs.
        content: String(m.content ?? "").slice(0, 1200),
      }))
      .filter((m: HistoryTurn) => m.content.trim().length > 0)
      // Six turns is three exchanges — enough to carry an occasion, a budget
      // and a stated preference forward, which is what follow-ups actually
      // depend on.
      .slice(-6);

    if (!query && !image) {
      return NextResponse.json({ error: "Query is required" }, { status: 400 });
    }

    // Without an API key we cannot generate answers — guide to categories.
    if (!isOpenAIConfigured()) {
      return NextResponse.json({
        answer: getCategoryFallbackMessage(locale),
        suggestCategories: true,
        stub: true,
      });
    }

    // When an image is attached, describe it first so the description can
    // actually drive RAG/product matching below — previously the image only
    // reached the final answer call, so uploading a photo with no typed
    // caption matched against an empty query.
    let searchQuery = query;
    if (image) {
      const detected = await detectImageSearchTerms(image, locale);
      if (detected) {
        searchQuery = query ? `${query} ${detected}` : detected;
      }
    }

    // Where the visitor actually is, used to prefer partners that ship to
    // them. Detected server-side rather than taken from the request body:
    // this decides which affiliate links someone is sent to, so it should not
    // be settable by the caller. Null means unknown, which applies no
    // preference at all rather than guessing a country.
    const visitorCountry = await detectCountry(request).catch(() => null);

    const chunks = await getActiveIndexedChunks().catch((ragError) => {
      console.error("[chat] rag load", ragError);
      return [] as IndexedChunk[];
    });

    let retrieved: IndexedChunk[] = [];
    if (chunks.length > 0) {
      try {
        const expanded = expandQueryForRetrieval(searchQuery || "");
        // Three chunks rather than five. The threshold already drops the
        // clearly-unrelated tail, and everything that survives is re-sent on
        // every iteration of the tool loop; the fourth and fifth chunk almost
        // never carried the answer.
        retrieved = await retrieveChunks(chunks, searchQuery || "", expanded, 3);
      } catch (ragError) {
        console.error("[chat] rag retrieve", ragError);
      }
    }

    // The AI decides for itself which specific products to surface by
    // calling find_products for each item it actually recommends, right as
    // it writes about it — this map collects the full product rows behind
    // each id the tool returns, so we can build real ChatProduct cards for
    // exactly (and only) what the reply ends up referencing inline.
    const fullProductRows = new Map<string, ChatProduct>();

    const toToolMatch = (m: Awaited<ReturnType<typeof findProductsForItem>>[number]): ToolProductMatch => ({
      id: m.id,
      nameEn: m.nameEn,
      // Resolved rather than taken raw, for the same reason toChatProduct
      // does it: a stored Arabic name can be English after any careless sync,
      // and this is the name the assistant writes into its reply.
      nameAr: arabicName(m),
      description: (locale === "ar" ? m.descriptionAr : m.descriptionEn) ?? m.descriptionEn ?? undefined,
      subcategory: m.subcategory ?? undefined,
      // Passed through verbatim so the assistant can see that a store tagged
      // "Thoub, Qutrah" does in fact sell thobes and shemaghs.
      tags: m.tags ?? undefined,
      // A real price, when some source actually carries one.
      //
      // Empty in practice today — the sheet's Price column is blank on all
      // 135 rows and the networks list stores rather than priced items — but
      // it is plumbed through so the moment a price does exist it is used as
      // fact instead of being estimated. A row priced at 0 is not a price.
      price: typeof m.price === "number" && m.price > 0 ? m.price : undefined,
      currency: m.currency ?? undefined,
      // 85 live coupons arrive with the network import; without this they sat
      // in the database and never reached an answer, so a question about
      // current offers could not be answered from real data.
      discountCode: m.discountCode ?? undefined,
    });

    const lookupProducts = async (item: string): Promise<ToolProductMatch[]> => {
      // resolveProductCategory prioritises the item's own words over the
      // page category, so an aside like "hotel in London" on the Fashion
      // page still resolves to travel instead of being force-matched.
      const matches = await findProductsForItem(item, category, 3, visitorCountry).catch((error) => {
        console.error("[chat] product tool lookup", error);
        return [];
      });
      matches.forEach((m) => fullProductRows.set(m.id, toChatProduct(m, locale)));
      return matches.map(toToolMatch);
    };

    // Same contract as lookupProducts, for a whole set at once. Every returned
    // row goes through fullProductRows too, so a bundle card can only ever be
    // built from partners that came out of the catalog.
    const lookupBundle = async (items: string[]) => {
      const parts = await findBundleForItems(items, category, visitorCountry).catch((error) => {
        console.error("[chat] bundle tool lookup", error);
        return [] as { item: string; matches: Awaited<ReturnType<typeof findProductsForItem>> }[];
      });
      parts.forEach((part) =>
        part.matches.forEach((m) => fullProductRows.set(m.id, toChatProduct(m, locale))),
      );
      return parts.map((part) => ({ item: part.item, matches: part.matches.map(toToolMatch) }));
    };

    // Real fares for a route, so the assistant quotes what is on sale instead
    // of a guessed range. City names are resolved to airport codes here rather
    // than asking the model for them: it does not reliably know that Dammam is
    // DMM, and a wrong code silently returns no fares.
    const lookupFlights = isTravelpayoutsConfigured()
      ? async (origin: string, destination: string) => {
          const [from, to] = await Promise.all([resolveCity(origin), resolveCity(destination)]);
          if (!from || !to) return [];
          const currency = visitorCountry === "AE" ? "AED" : "SAR";
          return getFlightQuotes(from, to, currency);
        }
      : undefined;

    // Decided here, from the message itself, rather than left to the model:
    // if the request resolves to one of the six categories or reads as a
    // complete set, the assistant must search before it answers. Greetings,
    // service questions and anything that resolves to neither are unaffected,
    // so a "what is Raghad AI?" still gets a plain answer with no cards.
    const requireSearch =
      Boolean(resolveProductCategory(searchQuery, category)) ||
      getSetComponents(searchQuery).length > 0;

    // A budget named anywhere in the thread still applies to the follow-up
    // that doesn't repeat it — "my budget is 2000 SAR" then "what about the
    // shoes?" is one request, and re-reading only the latest message would
    // drop the constraint exactly when the shopper expects it to hold. The
    // current message wins when it names a new figure.
    const budget =
      parseBudget(query, visitorCountry) ??
      [...history]
        .reverse()
        .filter((turn) => turn.role === "user")
        .reduce<ReturnType<typeof parseBudget>>(
          (found, turn) => found ?? parseBudget(turn.content, visitorCountry),
          null,
        );

    // What a returning shopper saved through the loyalty prompt, used as
    // background for this reply. Looked up once here rather than inside the
    // generator so a failure to read it costs nothing — an anonymous-quality
    // answer is a far better outcome than no answer.
    const session = await getSession();
    let savedPreferences: ShopperPreferences | null = null;
    if (session) {
      try {
        savedPreferences = (await findUserById(session.userId))?.preferences ?? null;
      } catch (prefError) {
        console.error("[chat] preferences", prefError);
      }
    }

    // A repeated opening question is answered from the response cache for no
    // tokens at all. Restricted to first-turn questions and to image-free
    // requests: once there is history, or a photo, the answer is specific to
    // this conversation and reusing it would be wrong rather than merely
    // stale.
    //
    // A signed-in shopper with saved preferences never reads from the cache:
    // their reply is shaped by what they saved, so serving them another
    // visitor's answer to the same words would quietly undo the
    // personalisation they registered for.
    const cacheKey =
      history.length === 0 && !image && !savedPreferences
        ? buildCacheKey({ query, locale, category, country: visitorCountry, budget })
        : null;
    if (cacheKey) {
      const cached = getCachedReply(cacheKey);
      if (cached) {
        return NextResponse.json({ ...cached, suggestCategories: false, sources: [], cached: true });
      }
    }

    let rawAnswer: string;
    let usedProductIds: string[];
    // Distinct pieces of a set the catalog served, used to decide whether the
    // loyalty prompt has anything to offer.
    let setPieces = 0;
    try {
      const result = await generateAnswerWithTools(
        query,
        retrieved,
        locale,
        category,
        lookupProducts,
        image,
        history,
        visitorCountry,
        lookupBundle,
        requireSearch,
        budget,
        lookupFlights,
        savedPreferences,
      );
      rawAnswer = result.text;
      usedProductIds = result.usedProductIds;
      setPieces = result.setPieces;
    } catch (aiError) {
      console.error("[chat] generate", aiError);
      return NextResponse.json({
        answer: getCategoryFallbackMessage(locale),
        suggestCategories: true,
        stub: true,
        errorCode: "ai_unavailable",
      });
    }

    if (!rawAnswer?.trim()) {
      return NextResponse.json({
        answer: getCategoryFallbackMessage(locale),
        suggestCategories: true,
        stub: true,
        errorCode: "empty_answer",
      });
    }

    // The AI appends this sentinel (never shown to the user) when it asked a
    // clarifying question instead of recommending — without checking for it,
    // the fallback below would guess a generic product grid for a reply that
    // deliberately isn't recommending anything yet, reintroducing the exact
    // "random unrelated cards" complaint this whole system was built to fix.
    const deferredProducts = /\[\[no-cards\]\]/.test(rawAnswer);
    const cleanedAnswer = rawAnswer.replace(/\s*\[\[no-cards\]\]\s*/g, "\n").trim();

    // Strip raw URLs, then neutralize feminine Arabic + fix RTL punctuation
    // so the chat UI never shows تأكدي/احجزي or leading-colon jumps.
    let answer = prepareChatDisplayText(stripRawUrls(cleanedAnswer, locale), locale);

    // A named product becomes a card of its own, pointing at that partner's
    // own search for it.
    //
    // This is what lets the assistant answer "which perfume?" with a perfume
    // instead of a shop list, without the failure the client's older build
    // had: it named four perfumes and sent the shopper to Sephora, Abdul Samad
    // Al Qurashi and a store that does not exist, none of which pay him. Here
    // the product may be named only for a partner whose search endpoint was
    // verified, and the destination is that partner with tracking attached.
    //
    // The marker is rewritten into an ordinary [[card:ID]] so everything
    // downstream — grouping, dedupe, the uncarded-partner backstop — keeps
    // working on one kind of placeholder.
    let productCardIndex = 0;
    answer = answer.replace(/\[\[product:([^\]|]+)\|([^\]]+)\]\]/g, (_match, rawId: string, rawName: string) => {
      const partnerId = rawId.trim().replace(/[^\w-]/g, "");
      const productName = rawName.trim().replace(/\s+/g, " ").slice(0, 90);
      const partner = fullProductRows.get(partnerId);
      if (!partner || !productName) return "";

      const searchUrl = buildProductSearchUrl(partnerId, partner.affiliateUrl, productName);
      // No verified search for this partner, or the product name came through
      // empty: fall back to the partner's own card rather than dropping the
      // recommendation. The shopper still reaches a shop that sells the thing.
      if (!searchUrl) return `[[card:${partnerId}]]`;

      const cardId = `${partnerId}~p${productCardIndex++}`;
      fullProductRows.set(cardId, {
        ...partner,
        id: cardId,
        name: productName,
        storeName: partner.name,
        description: undefined,
        // A price on this card would be a claim about a search result we have
        // not seen. The prompt forbids quoting one; this makes it impossible.
        price: undefined,
        discountCode: partner.discountCode,
        affiliateUrl: searchUrl,
      });
      usedProductIds = [...usedProductIds, cardId];
      return `[[card:${cardId}]]`;
    });

    // Guarantee a buy button for every partner the reply actually named.
    //
    // The prompt asks for this, but a basket answer routinely broke it: a
    // three-piece wedding look named six partners — quoting Vogacloset's
    // discount code MIV22 in the text — and then placed a bundle marker
    // carrying only two ids, so three named stores rendered with no card and
    // no link at all. Praising a store and quoting its code while giving the
    // shopper no way to reach it is the worst version of that failure.
    //
    // Matching is restricted to **bolded** spans because that is how the
    // assistant names partners, and a loose text search would misfire badly:
    // one partner is literally called "Trip", which appears in the word "trip"
    // in every travel answer.
    const boldSpans = [...answer.matchAll(/\*\*([^*]{2,80})\*\*/g)].map((m) =>
      normalizePartnerName(m[1]),
    );
    // The partner's name is rarely the whole bolded span — it is usually
    // labelled ("**Dress - JustFashionNow**"), so containment is what is
    // needed, matched on whole words so "Nike" cannot match "Nikeplus".
    //
    // Short names must match the span exactly. Three of the partners are
    // ordinary words — "Trip", "Lord", "Kiwi" — and a bolded "**Trip to
    // Dubai**" would otherwise card a flight-booking site because the
    // sentence happened to use the word.
    // The whole reply, normalized the same way, so a partner named in ordinary
    // prose is found too — not only one the assistant happened to bold.
    const normalizedAnswer = ` ${normalizePartnerName(answer)} `;
    const isNamedInReply = (name: string) => {
      const n = normalizePartnerName(name);
      if (!n) return false;
      if (boldSpans.some((span) => span === n || (n.length >= 5 && ` ${span} `.includes(` ${n} `)))) {
        return true;
      }
      // A single-word name must be emphasised to count. Several partners are
      // named after what they sell — one is literally called "Perfumes" — so
      // matching a lone word anywhere in the text would card a general store
      // every time the reply used that ordinary word. Multi-word names carry
      // enough of their own signal ("Amazon (Perfumes)", "Rove Hotels") to be
      // recognised wherever they appear.
      if (n.split(" ").filter(Boolean).length < 2) return false;
      return normalizedAnswer.includes(` ${n} `);
    };
    const alreadyReferenced = new Set(
      [...answer.matchAll(/\[\[(?:card|bundle):([^\]]+)\]\]/g)].flatMap((m) =>
        m[1]
          .split(",")
          // Both forms of every id, because a product card is carried under
          // "<partnerId>~p0" and stands for two things at once.
          //
          // It covers the PARTNER: without the stripped form, the backstop saw
          // Amazon named in the text with no card of its own and appended one,
          // so a reply recommending Tom Ford Black Orchid rendered the product
          // card and a bare Amazon card beside it — the shop-list answer the
          // product card exists to replace.
          //
          // And it covers ITSELF: the product row lives in fullProductRows too,
          // under the suffixed id and named after the product, so dropping the
          // raw form made the card look uncarded and appended a second copy of
          // the very marker that had just been written.
          .flatMap((raw) => {
            const id = raw.trim();
            return [id, id.replace(/~p\d+$/, "")];
          }),
      ),
    );
    const namedButUncarded = [...fullProductRows.values()].filter(
      (p) => !alreadyReferenced.has(p.id) && p.name && isNamedInReply(p.name),
    );
    if (namedButUncarded.length > 0) {
      // Appended rather than inserted: every placeholder renders in one group
      // beneath the reply anyway, so position carries no meaning.
      answer = `${answer}\n[[card:${namedButUncarded.map((p) => p.id).join(",")}]]`;
      usedProductIds = [...usedProductIds, ...namedButUncarded.map((p) => p.id)];
    }

    if (session && query) {
      try {
        await persistChatExchange(session.userId, query, answer);
      } catch (persistError) {
        console.error("[chat] persist", persistError);
      }
    }

    // De-duplicated by store name, not just by id. The sheet contains more
    // than one row for some partners, and a store can also arrive once from
    // the sheet and once from a network under a slightly different id, so two
    // separate find_products calls could each return "a" Stylewe and the
    // shopper saw the same shop carded twice.
    const seenStores = new Set<string>();
    let products = usedProductIds
      .map((id) => fullProductRows.get(id))
      .filter((p): p is ChatProduct => Boolean(p))
      .filter((p) => {
        const key = normalizePartnerName(p.name);
        if (seenStores.has(key)) return false;
        seenStores.add(key);
        return true;
      });
    let fallbackGrid = false;
    let isBundle = false;

    // The model sometimes finds real products but forgets to place any
    // placeholder, in which case showing them as a grid is better than
    // silently losing them.
    //
    // But it may equally have searched and then deliberately rejected every
    // result as unsuitable ("I don't have a partner for pens"). Forcing a
    // grid there contradicts the reply and reintroduces exactly the unrelated
    // cards this system exists to prevent — a lunch-bag retailer appeared
    // under a reply saying no evening bag was found. Distinguish the two by
    // whether the reply actually names any of the partners: naming one means
    // it meant to show it, naming none means it chose not to.
    // A marker only counts if the id inside it actually resolves to a product
    // we are sending. A malformed or invented id renders as nothing at all,
    // and treating it as "cards were placed" suppressed the grid fallback too
    // — so a reply that named a partner could arrive with no card and no buy
    // button anywhere, which is exactly what the shopper needs.
    const referencedIds = [...answer.matchAll(/\[\[(?:card|bundle):([^\]]+)\]\]/g)].flatMap((m) =>
      m[1].split(",").map((id) => id.trim()).filter(Boolean),
    );
    const productIds = new Set(products.map((p) => p.id));
    const hasInlineMarker = referencedIds.some((id) => productIds.has(id));
    const answerNamesAPartner = products.some((p) =>
      p.name && answer.toLowerCase().includes(p.name.toLowerCase()),
    );
    if (products.length > 0 && !hasInlineMarker) {
      // On a message with clear shopping intent the search was compulsory, so
      // results in hand and none referenced means the reply forgot to place a
      // placeholder, not that it weighed them and declined. Showing them is
      // right there. Where the search was optional, silence still means no.
      if (answerNamesAPartner || requireSearch) {
        fallbackGrid = true;
      } else {
        products = []; // the reply declined to recommend any of them
      }
    }

    // The model made zero find_products calls (or none matched) — fall back
    // to intent-based search so a genuine shopping question never ends up
    // with no cards at all, same as a query with no inline references. Skip
    // this entirely when the model deliberately asked a clarifying question
    // instead of recommending — showing a guessed grid there would be exactly
    // the "random unrelated cards" behavior this system replaces.
    // [[no-cards]] normally means the assistant deliberately asked a
    // clarifying question, and guessing a grid under it is the old "random
    // unrelated cards" behaviour. It does not override a compulsory search
    // though: on a plain shopping request the assistant is not entitled to
    // answer with advice alone, which is what it was doing for itineraries.
    if (products.length === 0 && (!deferredProducts || requireSearch)) {
      const fallback = await getProductsForChat({ query: searchQuery, category, locale, country: visitorCountry }).catch((error) => {
        console.error("[chat] fallback products", error);
        return { products: [], isBundle: false };
      });
      isBundle = fallback.isBundle;
      if (fallback.products.length > 0) {
        products = fallback.products.map((p) => toChatProduct(p, locale));
        fallbackGrid = true;
      }
      // Nothing beyond this point. There used to be a second fallback onto a
      // 58-row catalog compiled into the bundle (scripts/affiliate-links-data
      // .json), which fired whenever the database search came back empty. It
      // ignored Active, ignored Target_Country, and served links that were no
      // longer in the client's sheet at all — the exact opposite of "only ever
      // show what the sheet says". An empty result now stays empty, and the
      // reply says so.
    }

    if (cacheKey) {
      setCachedReply(cacheKey, { answer, products, fallbackGrid, isBundle });
    }

    // What the loyalty prompt would save if the shopper accepts it.
    //
    // Assembled here because this is where the facts are: the category the
    // request actually resolved to (not the page they happen to be on), the
    // country detected for the visit, and the budget parsed out of their own
    // words. The client offers it, the shopper accepts or ignores it, and
    // nothing is written until they do.
    const resolvedCategory = resolveProductCategory(searchQuery, category);
    // build_bundle served two or more distinct pieces, and they made it onto
    // the screen. Both halves matter: a set assembled but never rendered is
    // not one the shopper can keep.
    const builtASet = setPieces >= 2 && products.length >= 2;
    const savePrompt = {
      categories: resolvedCategory
        ? [resolvedCategory, ...(savedPreferences?.categories ?? []).filter((c) => c !== resolvedCategory)]
        : savedPreferences?.categories,
      country: visitorCountry ?? undefined,
      budget: budget?.amount,
      currency: budget?.currency,
      locale,
    };

    return NextResponse.json({
      answer,
      products,
      fallbackGrid,
      isBundle,
      // Offered only when the reply actually built a SET.
      //
      // Counting cards is not the same test: "an eSIM for the UK" returns two
      // partners, but they are two ways to buy one thing, and asking someone
      // to register over that is the kind of prompt people learn to dismiss
      // without reading. A bundle placeholder is the assistant's own signal
      // that it assembled several distinct pieces into one plan, which is the
      // moment the shopper has something worth keeping.
      offerSave: builtASet && !savedPreferences,
      preferences: savePrompt,
      suggestCategories: false,
      sources: retrieved.map((c) => ({
        id: c.id,
        source: c.metadata.source,
        category: c.metadata.category,
        preview: c.content.slice(0, 120),
      })),
    });
  } catch (error) {
    console.error("[chat]", error);
    return NextResponse.json({ error: "Chat request failed" }, { status: 500 });
  }
}
