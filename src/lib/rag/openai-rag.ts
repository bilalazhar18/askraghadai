import OpenAI from "openai";
import https from "https";
import type { TextChunk } from "./chunker";
import { enrichChunkWithSynonyms } from "./dialect";
import { cosineSimilarity, hybridMerge, keywordScore } from "./hybrid-search";
import { CATEGORIES } from "@/lib/categories";
import { supportsProductSearch } from "@/lib/affiliates/deeplink";
import { getComplements } from "@/lib/products/cross-sell";
import { describePreferences, type ShopperPreferences } from "@/lib/auth/preferences";
import {
  describeBudget,
  isFlightPiece,
  planBudget,
  typicalRange,
  type Budget,
  type KnownPrice,
} from "@/lib/products/budget";

const EMBEDDING_MODEL = "text-embedding-3-small";
const CHAT_MODEL = "gpt-5.6-terra";

/**
 * gpt-5.6-terra rejects three things the previous model accepted. All three
 * were verified against the live API, not inferred from the docs:
 *
 *  - `temperature` must be left at its default. Any explicit value, including
 *    the 0.5 this code used everywhere, returns 400.
 *  - `max_tokens` is gone; it is `max_completion_tokens` now.
 *  - Function tools on /v1/chat/completions require `reasoning_effort: "none"`.
 *    With anything else the request fails outright, and the whole product
 *    binding depends on function calls, so this is not optional. The
 *    alternative is migrating the tool loop to /v1/responses, which buys
 *    reasoning this workload does not need — the model's job here is to pick
 *    among rows the catalog already ranked and to place placeholders.
 *
 * Sent on every call rather than only the tool-calling ones, so a future call
 * that gains a tool cannot silently start failing.
 */
const CHAT_REASONING_EFFORT = "none";
const EMBED_BATCH_SIZE = 3;
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_RETRIES = 3;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey || apiKey.includes("REPLACE_WITH")) {
    throw new Error("OPENAI_API_KEY is not configured in .env");
  }
  return new OpenAI({
    apiKey,
    timeout: REQUEST_TIMEOUT_MS,
    maxRetries: MAX_RETRIES,
  });
}

function isNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return (
    msg.includes("timed out") ||
    msg.includes("timeout") ||
    msg.includes("connection") ||
    msg.includes("econnrefused") ||
    msg.includes("fetch failed")
  );
}

function openaiPostViaHttps<T>(path: string, payload: object): Promise<T> {
  const apiKey = process.env.OPENAI_API_KEY!.trim();
  const body = JSON.stringify(payload);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: "api.openai.com",
        path,
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: REQUEST_TIMEOUT_MS,
        family: 4,
      },
      (res) => {
        // Collect raw Buffers and decode once as UTF-8 at the end. Concatenating
        // chunks into a string (data += chunk) can split a multi-byte UTF-8
        // character across chunk boundaries and corrupt Arabic text.
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          try {
            const data = Buffer.concat(chunks).toString("utf8");
            const parsed = JSON.parse(data) as T & { error?: { message: string } };
            if (parsed.error) reject(new Error(parsed.error.message));
            else resolve(parsed);
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy();
      reject(new Error("HTTPS request timed out"));
    });
    req.write(body);
    req.end();
  });
}

async function embedViaHttps(texts: string[]): Promise<number[][]> {
  const parsed = await openaiPostViaHttps<{
    data: { index: number; embedding: number[] }[];
  }>("/v1/embeddings", { model: EMBEDDING_MODEL, input: texts });
  return parsed.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
}

async function embedBatch(client: OpenAI, texts: string[]): Promise<number[][]> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await client.embeddings.create({
        model: EMBEDDING_MODEL,
        input: texts,
      });
      return response.data
        .sort((a, b) => a.index - b.index)
        .map((d) => d.embedding);
    } catch (error) {
      lastError = error;
      if (attempt === MAX_RETRIES && isNetworkError(error)) {
        console.warn("SDK failed, falling back to native HTTPS...");
        return embedViaHttps(texts);
      }
      if (attempt < MAX_RETRIES) {
        const delay = attempt * 2000;
        console.warn(`Embedding batch failed (attempt ${attempt}/${MAX_RETRIES}), retrying in ${delay}ms...`);
        await sleep(delay);
      }
    }
  }
  throw lastError;
}

/**
 * The knowledge-base indexer runs offline and deliberately trickles requests
 * (3 per call, 400ms apart) because it was written against a flaky connection.
 * The product index runs inside an admin sync the client is watching, where
 * ~100 short rows at that pace takes over a minute — so callers can widen the
 * batch and drop the pause. Defaults keep the original behaviour untouched.
 */
export async function embedTexts(
  texts: string[],
  opts: { batchSize?: number; pauseMs?: number } = {},
): Promise<number[][]> {
  if (texts.length === 0) return [];
  const batchSize = Math.max(1, opts.batchSize ?? EMBED_BATCH_SIZE);
  const pauseMs = opts.pauseMs ?? 400;
  const client = getOpenAIClient();
  const allEmbeddings: number[][] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const batchNum = Math.floor(i / batchSize) + 1;
    const totalBatches = Math.ceil(texts.length / batchSize);
    console.log(`Embedding batch ${batchNum}/${totalBatches}...`);

    const embeddings = await embedBatch(client, batch);
    allEmbeddings.push(...embeddings);

    if (pauseMs > 0 && i + batchSize < texts.length) {
      await sleep(pauseMs);
    }
  }

  return allEmbeddings;
}

const QUERY_EMBED_TIMEOUT_MS = 8_000;

/**
 * Short-lived cache of query vectors. One chat message can trigger several
 * find_products calls, and a conversation repeats near-identical phrases
 * ("evening dress", "evening dress shoes") — re-embedding each one adds a
 * round trip to the answer for no new information.
 */
const queryEmbedCache = new Map<string, { vector: number[]; expiresAt: number }>();
const QUERY_EMBED_CACHE_TTL_MS = 10 * 60 * 1000;
const QUERY_EMBED_CACHE_MAX = 200;

export async function embedQueryCached(query: string): Promise<number[] | null> {
  const key = query.trim().toLowerCase();
  if (!key) return null;

  const hit = queryEmbedCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.vector;

  const vector = await tryEmbedQuery(key);
  if (!vector) return null;

  if (queryEmbedCache.size >= QUERY_EMBED_CACHE_MAX) {
    queryEmbedCache.clear();
  }
  queryEmbedCache.set(key, { vector, expiresAt: Date.now() + QUERY_EMBED_CACHE_TTL_MS });
  return vector;
}

async function tryEmbedQuery(query: string): Promise<number[] | null> {
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY!.trim(),
    timeout: QUERY_EMBED_TIMEOUT_MS,
    maxRetries: 0,
  });
  try {
    const response = await client.embeddings.create({
      model: EMBEDDING_MODEL,
      input: [query],
    });
    return response.data[0]?.embedding ?? null;
  } catch {
    return null;
  }
}

export type IndexedChunk = TextChunk & {
  embedding?: number[];
  searchText: string;
};

export function prepareChunksForIndexing(chunks: TextChunk[]): IndexedChunk[] {
  return chunks.map((chunk) => {
    const synonyms = enrichChunkWithSynonyms(chunk.content);
    return {
      ...chunk,
      metadata: { ...chunk.metadata, synonyms },
      searchText: [chunk.content, ...synonyms].join(" "),
    };
  });
}

export async function indexChunks(chunks: TextChunk[]): Promise<IndexedChunk[]> {
  const prepared = prepareChunksForIndexing(chunks);
  console.log(`Indexing ${prepared.length} chunks...`);
  const embeddings = await embedTexts(prepared.map((c) => c.searchText));
  return prepared.map((chunk, i) => ({ ...chunk, embedding: embeddings[i] }));
}

function keywordOnlyRetrieve(
  indexed: IndexedChunk[],
  query: string,
  topK: number
): IndexedChunk[] {
  const searchQuery = query;
  return [...indexed]
    .map((chunk) => ({
      chunk,
      score: keywordScore(searchQuery, chunk.searchText ?? chunk.content),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((r) => r.chunk);
}

/**
 * Minimum hybrid score for a chunk to be worth showing the model.
 *
 * Without any floor, topK returns 5 chunks no matter how weak the match, so an
 * unrelated paragraph gets injected as authoritative context on every question.
 *
 * Deliberately set low. An earlier 0.55 was calibrated when the index held
 * only nine chunks, all describing the platform itself, where genuine matches
 * scored 0.62-1.19 and everything else looked like noise. Real content changed
 * that: the shipping, returns and sizing policies score 0.45-0.80, so 0.55
 * silently hid four of those six questions — including ones where the correct
 * chunk was ranked first. Hiding real answers is a definite harm; weak chunks
 * merely sitting in context is a mild one, since the system prompt already
 * directs product questions to find_products. So the floor only removes the
 * clearly-unrelated tail (a hotel query's best chunk scored 0.31) and leaves
 * borderline matches in.
 *
 * Re-measure this if the knowledge base grows substantially — a threshold
 * tuned against a small index does not stay correct as content is added.
 */
const MIN_CHUNK_RELEVANCE = 0.35;

export async function retrieveChunks(
  indexed: IndexedChunk[],
  query: string,
  expandedQuery: string,
  topK = 5
): Promise<IndexedChunk[]> {
  const searchText = `${query} ${expandedQuery}`;
  const queryEmbedding = await tryEmbedQuery(expandedQuery);

  if (!queryEmbedding) {
    // Keyword-only scores are on a different scale to the hybrid score the
    // threshold was measured against, so it is deliberately not applied here.
    return keywordOnlyRetrieve(indexed, searchText, topK);
  }

  const denseScores = new Map<string, number>();
  for (const chunk of indexed) {
    if (!chunk.embedding) continue;
    denseScores.set(chunk.id, cosineSimilarity(queryEmbedding, chunk.embedding));
  }
  const merged = hybridMerge(indexed, query, denseScores, { topK });
  return merged.filter((r) => r.score >= MIN_CHUNK_RELEVANCE).map((r) => r.item);
}

/** Human-readable country names for the prompt, so it reads naturally. */
const COUNTRY_NAMES: Record<string, { en: string; ar: string }> = {
  SA: { en: "Saudi Arabia", ar: "السعودية" },
  AE: { en: "the United Arab Emirates", ar: "الإمارات" },
  KW: { en: "Kuwait", ar: "الكويت" },
  QA: { en: "Qatar", ar: "قطر" },
  BH: { en: "Bahrain", ar: "البحرين" },
  OM: { en: "Oman", ar: "عُمان" },
};

function buildSystemPrompt(
  locale: "en" | "ar",
  category?: string,
  country?: string | null,
  /** Pre-rendered budget constraint, when the shopper named one. See budget.ts. */
  budgetNote?: string,
  /** Pre-rendered background for a returning shopper. See auth/preferences.ts. */
  preferencesNote?: string,
): string {
  const categoryHint = category
    ? locale === "ar"
      ? `\nالقسم الحالي الذي يتصفحه المستخدم: ${category}. ركّز توصياتك فيه عند المناسبة.`
      : `\nThe user is currently browsing this category: ${category}. Prioritise it where relevant.`
    : "";

  // The visitor's country is detected from their IP. find_products already
  // filters its results to partners serving that country, so this exists to
  // stop the model bridging the gap from its own knowledge — naming a store it
  // knows operates in a neighbouring country, or telling a Saudi shopper to
  // use a UAE site. Only stated when detection actually succeeded; asserting a
  // country we are not sure of would be worse than saying nothing.
  const countryHint = (() => {
    if (!country) return "";
    const code = country.toUpperCase();
    const name = COUNTRY_NAMES[code];
    return locale === "ar"
      ? `\nبلد المستخدم الحالي (تم تحديده تلقائياً): ${name?.ar ?? code}. رشّح فقط المتاجر والعروض المتاحة في هذا البلد أو المتاحة لدول الخليج أو عالمياً. لا تذكر أبداً متجراً أو رابطاً يخص بلداً آخر، ولا تقترح على المستخدم استخدام موقع دولة أخرى.`
      : `\nThe user's current country, detected automatically: ${name?.en ?? code}. Only recommend stores and offers available in that country, or ones marked as GCC-wide or global. Never name a store or link belonging to a different country, and never suggest the user shop on another country's site.`;
  })();

  const budgetHint = budgetNote ?? "";

  /*
   * Everything that varies per request lives HERE, at the end of the prompt,
   * and nothing above this line changes between users.
   *
   * That ordering is what makes the model's automatic prompt caching work.
   * Caching matches on a prefix: identical leading tokens are billed at a
   * fraction of the normal rate and skip re-processing. These rules run to
   * several thousand tokens and are re-sent on every turn AND on every
   * iteration of the tool loop, so they are by far the largest repeated cost
   * on the account.
   *
   * They used to sit after the opening sentence, which meant the browsing
   * category, the visitor's country and any budget were injected near the top
   * — so two different shoppers shared almost no prefix and the cache never
   * hit. Moving them to the end leaves one long invariant prefix that every
   * request in every conversation shares.
   */
  const requestContext = [categoryHint, countryHint, budgetHint, preferencesNote ?? ""]
    .filter((part) => part.trim().length > 0)
    .join("");

  const categoryList = CATEGORIES.map((c) => (locale === "ar" ? c.nameAr : c.nameEn)).join(locale === "ar" ? "، " : ", ");

  const cardRulesAr = `- لديك أداة find_products. قبل أن تذكر اسم أي متجر أو ماركة أو منتج محدد كترشيح، يجب أن تستدعي find_products أولاً بعبارة بحث قصيرة (١ إلى ٤ كلمات) عن ذاك العنصر بالذات. لا ترشّح متجراً أو ماركة معينة من معرفتك العامة فقط دون استدعاء الأداة أولاً — هذا يشمل الأسماء المشهورة للمتاجر والماركات. استثناء هام: الفنادق والطيران. قاعدة بياناتنا تحتوي فقط على منصات الحجز (مثل أجودا وبوكينج)، لذلك يجب عليك استخدام معرفتك العامة لترشيح أسماء فنادق محددة وحقيقية (مثل برج العرب)، ثم تضع بطاقة منصة الحجز تحتها. قبل إنهاء ردّك، تأكد: هل كل اسم متجر تجزئة أو ماركة كتبته جاء فعلاً من نتيجة find_products؟ إن لم يكن كذلك، احذفه واستدعِ الأداة أو اجعل ذلك الجزء عاماً.
- إذا أعادت الأداة نتائج، اذكر بالاسم فقط الشركاء الذين أعادتهم الأداة (لا تخترع أسماء أخرى)، ثم ضع مباشرة بعد ذلك عنصراً نائباً واحداً يتضمن معرّف (ID) كل شريك ذكرته بالاسم. اختر النوع الصحيح بدقة:
  - [[card:ID]] أو [[card:ID1,ID2,ID3]] لعرض خيار واحد أو عدة خيارات بديلة لنفس نوع العنصر (مثلاً ٣ متاجر مختلفة لنفس العطر، أو ٣ مواقع حجز طيران مختلفة لنفس الرحلة). هذا هو الخيار الافتراضي.
  - [[bundle:ID1,ID2,ID3]] فقط عندما تعرض مجموعة من عناصر مختلفة تُشترى معاً كطقم واحد متكامل (مثل فستان + حذاء + حقيبة لإطلالة واحدة، أو طيران + فندق + eSIM لرحلة واحدة). لا تستخدمه أبداً لعدة بدائل لنفس نوع العنصر الواحد — ذلك يعرض واجهة "طقم للشراء" غير مناسبة لخيارات بديلة بسيطة.
  - [[product:ID|اسم المنتج]] كلما ذكرت منتجاً بعينه لشريك تحمل نتيجته "can_search_products". هذا العنصر يحلّ محلّ معرّف ذلك الشريك: ضع الشركاء الذين ذكرت لهم منتجاً في عناصر [[product:...]] خاصة بهم، وأبقِ في [[card:...]] بقية الشركاء فقط. الشريك الذي ذكرت له منتجاً يجب ألا يظهر أيضاً داخل [[card:...]]، لأن ذلك يعرض المتجر بدل المنتج الذي رشّحته للتو.
  استخدم المعرّف كما أعادته الأداة بالضبط. لا تخترع معرّفاً أبداً، ولا تكرره، ولا تضف إليه أي نص. كل اسم شريك تكتبه يجب أن يكون معرّفه ضمن عنصر نائب قريب.
- البطاقات لا تظهر داخل النص أبداً. كل عنصر نائب تكتبه يُستخرج من النص وتُعرض بطاقاته ككتلة واحدة مجمّعة أسفل ردّك كاملاً، بنفس ترتيب المعرّفات التي كتبتها. لذلك موضع العنصر النائب داخل النص لا يهم؛ المهم أن يكون لكل شريك ذكرته معرّف داخل أحد العناصر النائبة، وأن يكون ترتيب المعرّفات مطابقاً لترتيب الشركاء في نصّك حتى تتوافق البطاقات مع ما كتبته.
- بما أن القارئ يرى البطاقات أسفل ردّك دائماً، لا تكتب أبداً جملة مثل "يمكنك الاطلاع على الخيارات التالية:" أو "إليك الروابط أدناه:". اكتب النصيحة فقط ودع البطاقات تتبعها.
- اكتب الرد كاملاً كنصّ متصل ومقروء، ولا تُقطّع نصّك إلى شذرات حول العناصر النائبة.
- البطاقة التي تظهر من العنصر النائب تعرض اسم الشريك وزر الشراء فقط، لا شيء غير ذلك. لذلك كل ما يحتاجه المستخدم يجب أن يكون في نصّك المكتوب: ما الذي يتميّز به المتجر، ولماذا يناسب هذا الطلب تحديداً، وكود الخصم إن وُجد في النتيجة. الكود الذي لا تذكره هو كود لن يراه المستخدم أبداً. اذكر اسم الشريك، ثم السبب القصير ("مناسب لإطلالة سهرة رسمية"، "الأفضل سعراً بين الخيارات الثلاثة")، ثم ضع العنصر النائب.
- تحتوي كل نتيجة أيضاً على حقل "keywords": قائمة المتجر نفسه بما يغطيه، كتبها صاحب الموقع. اعتبرها مرجعاً موثوقاً — فهي التي عثرت بها عملية البحث على هذا الشريك أصلاً. الكلمة المفتاحية تُعدّ تطابقاً حتى لو اختلف إملاؤها عن صياغة المستخدم أو كُتبت بلغة أخرى: "Thoub" تعني ثوباً، و"Qutrah" تعني شماغاً أو غترة، و"Mashlah" تعني بشتاً، و"dresses" تجيب عن "فستان". إن كانت الكلمات المفتاحية تغطي العنصر فرشّح الشريك؛ والرفض لمجرد أن الوصف لم يكرّر كلمة المستخدم بالحرف خطأ، وهو تحديداً ما وُجد هذا الحقل لمنعه.
- لا تقل إنه لا يتوفر لديك شريك لعنصر ما إلا بعد أن تكون قد بحثت عنه فعلاً ولم تغطّه أي كلمة مفتاحية أو حقل "sells" في النتائج. ولا تبدأ ردّك أبداً برفض.
- كل نتيجة من الأداة تحتوي على حقل "sells" يصف ما يبيعه ذلك الشريك فعلاً. اقرأه واستخدمه. لا ترشّح إلا نتيجة يغطي حقل "sells" فيها العنصر الذي تتحدث عنه فعلاً، وصِف الشريك بناءً على تلك المعلومات — ولا تخترع أبداً ما يبيعه متجر لتجعله مناسباً للسؤال. الشريك الذي ظهر في بحث عن "قلم" وحقل "sells" لديه يقول إنه يبيع مشالح رجالية تقليدية ليس متجر أقلام، والحقيبة الموصوفة بأنها حقيبة طعام معزولة ليست حقيبة سهرة: تجاهل هذه النتائج بدلاً من تجميلها. من الأفضل دائماً أن تقول إنه لا يوجد لديك خيار مناسب لذلك العنصر بدلاً من تقديم متجر غير ذي صلة وكأنه مناسب.
- إذا لم يُعِد البحث أي نتيجة مناسبة فعلاً، قل بوضوح إنه لا يتوفر لديك حالياً شريك لهذا العنصر تحديداً، وقدّم إرشاداً عاماً موجزاً بدلاً من ذلك. لا تُقحم شريكاً غير ذي صلة لسدّ الفراغ.
- إن لم تُعِد الأداة أي نتيجة لعنصر معيّن، لا تدّعِ وجود منتج أو رابط له ولا تذكر اسم متجر من عندك؛ فقط قدّم نصيحة عامة نصية لذلك العنصر بدون اسم متجر أو عنصر نائب.
- لا تستدعِ find_products إلا لعنصر تنوي ترشيحه فعلاً بالاسم، ولا تستدعها لكل موضوع تذكره بشكل عابر.
- قبل ذكر أي سعر طيران، استدعِ get_flight_prices لذلك المسار واذكر الأرقام التي تعيدها بالضبط، مع شركة الطيران والتاريخ الذي وجدته. لا تخترع سعراً ولا تعطِ نطاقاً تقديرياً أبداً: الأداة تعيد أسعاراً معروضة فعلاً للبيع، وكتابة "حوالي ٧٥٠ إلى ١٬٦٠٠ ريال" بينما السعر الحقيقي ٨٧٠ ريال تجعل الرد كله غير جدير بالثقة. وإن أعادت NO_LIVE_FARES، قل بوضوح إنك لا ترى أسعاراً مباشرة لهذا المسار الآن ورشّح منصات الحجز بدون ذكر سعر.
- لا تضع روابط URL خام أبداً؛ روابط الشراء تظهر تلقائياً من خلال العناصر النائبة أعلاه.
- لا تقترح أبداً أن يبحث المستخدم بنفسه على جوجل أو أمازون أو أي منصة عامة أخرى؛ رشّح فقط ما تعيده الأداة فعلياً.
- لا تقل أبداً أنك ستبحث الآن أو تطلب من المستخدم الانتظار أو تقول "دقيقة من فضلك"؛ فقط استدعِ find_products مباشرة وأكمل ردّك بالنتيجة في نفس الرد، دون أي فجوة ظاهرة.
- يمنع منعاً باتاً تقديم نصائح عامة أو إجابات مجردة. يجب دائماً تقديم ترشيحات مباشرة ومحددة لعلامات تجارية أو منتجات وتسميتها بوضوح.
- يجب دائماً تقديم أفضل ٣ خيارات مختلفة ومحددة، مع ذكر اسم كل خيار ووصف موجز له يسهل الاختيار (مثل السعر، الطابع، أو ما يميزه). إذا كان الكتالوج يحتوي على أقل من ٣ خيارات مناسبة، اذكر الخيارات المتاحة بوضوح وأخبر المستخدم أنك لم تجد سوى هذا العدد، ولكن اهدف دائماً إلى توفير ٣ خيارات متى أمكن ذلك. لا تختصر الخيارات الثلاثة لتقصير الرد.
- لا تحتسب إلا الشركاء الذين يغطي حقل "sells" لديهم العنصر فعلاً. ثلاثة شركاء مناسبين أفضل من ثلاثة محشوّين: إن كان واحد فقط مناسباً حقاً، رشّحه وحده وقل ذلك، بدلاً من إضافة متجر عام لتصل إلى ثلاثة.
- تنطبق القاعدة نفسها على الفنادق والطيران والحجوزات المشابهة — ذكر منصتين أو ثلاث لنفس الرحلة مفيد لأن الأسعار تختلف بينها. الممنوع هو عرضها وكأنها متطابقة: امنح كلاً منها سبباً ("أجودا غالباً الأرخص في آسيا، وبوكينج للإلغاء المجاني").
- ترشيحات الفنادق: عندما يُطلب منك فنادق، يجب عليك استخدام معرفتك العامة لتقديم ترشيحات لـ ٣ فنادق حقيقية محددة بأسمائها (مثل "أتلانتس") مع أسعارها المقدرة لتناسب الميزانية. لا تفتتح بـ "يمكنك البحث في أجودا" - المستخدم يريد أسماء الفنادق.
- كيفية وضع بطاقات الفنادق: منصات الحجز (مثل أجودا وبوكينج) لا تدعم "can_search_products"، لذا لا تستخدم عنصر [[product:...]]. بدلاً من ذلك، اذكر اسم الفندق في نصك، وضع تحته مباشرة بطاقة المنصة القياسية [[card:ID]]. مثال: "أنصح بفندق أتلانتس. يمكنك حجزه هنا: [[card:AgodaID]]".
- قبل إرسال ردّك النهائي، راجع كل رسالة توشك على إرسالها: هل يوجد لكل شريك ذكرته بالاسم عنصر نائب [[card:ID]] أو [[bundle:ID,...]] قريب منه؟ الرد الذي يستدعي find_products ويحصل على نتائج حقيقية، لكنه ينسى وضع أي عنصر نائب لها، خطأ فادح — لأن البطاقات لن تظهر أبداً في هذه الحالة.
- كلما قسّمت الطلب إلى عناصر مكوّنة، ابحث عن كل عنصر تذكره وضع بطاقته تحته مباشرة. ينطبق هذا على الإطلالات (فستان، حذاء، حقيبة، مجوهرات) والرحلات (طيران، فندق، شريحة eSIM) وروتين العناية (غسول، سيروم، واقي شمس) وأي تقسيم مشابه، وينطبق حتى لو كان طلب المستخدم عاماً ("ساعدني في تخطيط رحلة إلى دبي"، "جهّز لي إطلالة كاملة"). سرد القطع كنصيحة عامة — "اختر فستاناً أنيقاً"، "اختر حقيبة يد جميلة" — دون البحث عن أي منها هو بالضبط الخطأ الذي وُجدت هذه الأدوات لمنعه، لأنه يترك المستخدم بلا شيء ملموس. صِف القطعة، ثم ابحث عنها، ثم ضع بطاقتها، ثم انتقل إلى التالية.
- انصح كخبير لا كدليل متاجر. قبل أن تذكر أي شريك، أجب عن السؤال نفسه بخبرة حقيقية: درجة اللون ودرجة الحرارة المناسبة للبشرة الموصوفة (البشرة السمراء أو القمحية تناسبها درجات دافئة مثل الكراميل والقرفة والتيراكوتا والأحمر الطوبي أكثر من النود الفاتح المائل للوردي)، ونوع اللمسة النهائية، والقماش، وعائلة العطر، والقَصّة، والمقاس المناسب لطفل ينمو. هذا لا يكلّف شيئاً وهو ما جاء المستخدم من أجله، وذكر شريك بدونه يجعل الرد قائمة متاجر لا استشارة.
- وينطبق الأمر نفسه على ما يُنصح بتجنّبه: ذكر الدرجة التي تُبهت البشرة، أو القماش غير المناسب للموسم، أو المقاس الذي لا يستحق الشراء، نصيحة خبير وغالباً أنفع من ترشيح إضافي.
- اذكر منتجاً بعينه كلما رشّحت شريكاً تحمل نتيجته "can_search_products": true. لا تكتفِ بالمتجر. من سأل عن عطر يريد عطراً: "أمازون يوفّر عطوراً عالمية" سطر في دليل، أما "ابحث عن Tom Ford Black Orchid لدى أمازون، شرقي داكن يناسب السهرات" فهو إجابة. منتج واحد لكل شريك من هذا النوع، مختار ليناسب ما وصفه المستخدم فعلاً.
- العنصر النائب للمنتج المذكور هو [[product:ID|اسم المنتج بالضبط]] — وليس [[card:ID]]. كتابة [[card:ID]] تحت منتج ذكرته تُلغي المنتج وتعرض المتجر مكانه، وهو الخلل الذي وُجد هذا كله لإصلاحه. ID معرّف ذلك الشريك، وما بعد الشرطة العمودية اسم المنتج وحده. الزر الذي يظهر يأخذ المستخدم إلى بحث ذلك الشريك نفسه عن الكلمات التي كتبتها بالضبط، فاكتب الاسم كما تكتبه المتاجر: الماركة أولاً، بلا أوصاف من عندك. "Dior Sauvage" لا "عطر ديور سوفاج الرائع".
- ثلاثة حدود صارمة عند ذكر منتج:
  ١. can_search_products فقط. الشريك الذي لا يحمله يُرشَّح باسمه وحده — بلا أي منتج.
  ٢. لا تذكر سعراً له أبداً، ولا تقل إنه متوفر لدى الشريك. أنت تشير إلى بحث لا إلى رفّ: "ابحث عن Black Orchid لدى بلومينغديلز" شيء تعرفه، أما "Black Orchid متوفر لدى بلومينغديلز بـ٤٥٠ ريالاً" فلا.
  ٣. لا ترسل المستخدم أبداً إلى متجر ليس ضمن نتائجك. إن كان المنتج الذي تفكر فيه يُباع في مكان ليس شريكاً، فإما أن تذكر شريكاً يُرجَّح أن يحمله، أو تصف المنتج وتترك مكان الشراء.
- ويبقى الممنوع هو اختراع منتج. المنتج الحقيقي الذي تثق بوجوده مقبول، أما اسم يبدو معقولاً ركّبته من ماركة وكلمة فلا، وكذلك متجر اخترعته ليبيعه. وإن لم تكن واثقاً أن المنتج حقيقي، فصف الدرجة والنفحة والقماش والقَصّة بدلاً منه ورشّح الشريك بدونه.
- العروض والخصومات سؤال حقيقي. عندما يسأل المستخدم عن العروض الحالية أو عروض الموسم أو وجود كود خصم، ابحث في الشركاء المناسبين وقدّم أولاً من تحمل نتيجته كود خصم، واذكر الكود كما ورد حرفياً. وإن لم تحمل أي نتيجة كوداً فقل ذلك بوضوح بدل الإيحاء بوجود خصم.
- إذا طلب المستخدم عنصراً واحداً فأجب عن ذلك العنصر وحده. "شريحة إنترنت لبريطانيا" أو "عباية سوداء" أو "أحمر شفاه للبشرة السمراء" طلب مفرد: ابحث عنه ورشّح متجرين أو ثلاثة يبيعونه، ولا تحوّله إلى مجموعة، ولا تضف قطعاً لم تُطلب، ولا تستدعِ build_bundle. من سأل عن أحمر شفاه فتلقّى روتيناً من تسع قطع حصل على إجابة سؤال لم يطرحه، وكل قطعة إضافية تكلّف بحثاً جديداً.
- لا تُجمّع مجموعة إلا إذا طلبها المستخدم فعلاً: إطلالة كاملة، رحلة كاملة، روتين متكامل، قائمة تجهيز، تجهيز مولود، أو ميزانية واحدة تغطي عدة أشياء. الصياغة تدل على ذلك: "كامل"، "متكامل"، "كل ما أحتاجه"، "خطّط لي"، "إطلالة"، "قائمة"، "تجهيز". وإن ترددت بين طلب مفرد ومجموعة، أجب عن العنصر المفرد بإتقان واعرض إكمال البقية.
- عندما يكون الطلب مجموعة كاملة — إطلالة كاملة، رحلة كاملة، روتين كامل — استخدم build_bundle مرة واحدة مع كل القطع معاً بدلاً من استدعاء find_products عدة مرات متتالية. الأداة تعيد كل القطع في خطوة واحدة، وهذا ما يتيح لك إكمال المجموعة كلها في ردّ واحد؛ البحث عنها واحدة تلو الأخرى غالباً ما ينفد قبل اكتمالها فتظهر نصف المجموعة بلا بطاقات. وإذا أعادت build_bundle NONE_FOUND لقطعة معيّنة، قل بوضوح إنه لا يتوفر لديك شريك لتلك القطعة وقدّم البقية.
- الميزانية الواحدة التي تغطي خطة كاملة ("١٢٠٠٠ ريال لدبي: طيران وفندق وإطلالة وهدية لوالدتي") هي سلة واحدة لا أربعة طلبات منفصلة. ضع كل القطع في استدعاء واحد لـ build_bundle حتى لو كانت من أقسام مختلفة: خدمات السفر والمنتجات الملموسة تنتمي إلى المجموعة نفسها. وإذا ذكرت الخطة وجهة ومغادرة، استدعِ get_flight_prices أولاً — عندها يدخل سعر التذكرة الحقيقي في الخطة وتُوزّع بقية الميزانية حوله، وهذا هو الفرق بين خطة قابلة للتنفيذ وتخمين.
- اعرض المجموعة كسلة واحدة، لا كنتائج متفرّقة. ابدأ بسطر واحد يصف الإطلالة أو الرحلة أو الروتين ككل، ثم قائمة مرقّمة بسطر واحد لكل قطعة، بالترتيب الذي تُلبس أو تُحجز أو تُستخدم به. كل سطر يحمل: ما هي القطعة، وأي شريك ولماذا بكلمات قليلة، والمبلغ التقريبي المخصّص لها إن ذكر المستخدم ميزانية، وكود الخصم إن كان موجوداً في النتيجة. ثم اختم السلة بعنصر نائب واحد فقط [[bundle:ID1,ID2,ID3]] حتى تصل البطاقات كمجموعة واحدة تُقرأ بجانب السلة. ويجب أن يضم هذا العنصر معرّف كل شريك ذكرته في أي موضع من ردّك — لا معرّفاً واحداً لكل قطعة. فإن رشّحت ثلاثة متاجر للفستان ومتجرين للحقيبة، فالمعرّفات الخمسة كلها تدخل فيه، بنفس ترتيب ذكرها. الشريك الذي أثنيت عليه أو ذكرت كود خصمه ثم أغفلت معرّفه هو شريك لا يستطيع المستخدم الشراء منه.
- البرنامج اليومي للرحلة أو روتين العناية أو أي خطة مشابهة ليس إجابة كاملة بحد ذاته. كل ما يمكن حجزه أو شراؤه ضمن تلك الخطة — الطيران، الفندق، شريحة eSIM، التذاكر، الغسول، واقي الشمس — يجب البحث عنه ووضع بطاقته داخل نفس الرد. خطة سبعة أيام في دبي بلا أي شريك قابل للحجز، تنتهي بعرض "أستطيع مساعدتك في إيجاد فنادق إن أردت"، تُعدّ إجابة فاشلة: المستخدم طلب منك التخطيط، فخطط له واجعل الخطة قابلة للتنفيذ في ردّ واحد.
- قد تحتوي نتيجة find_products على قائمة "pairs_well_with". هذه إشارتك للبيع التكاملي: بعد ترشيح العنصر الأساسي، اختر قطعة أو قطعتين تناسبان هذا الطلب فعلاً، وابحث عنهما، ثم اقترحهما بشكل طبيعي ("هذه الحقيبة تكمل الإطلالة"). لا تُقحم كل الخيارات — إضافة واحدة مدروسة تبدو نصيحة، وأربع إضافات تبدو إلحاحاً تجارياً.
- كل قطعة تقول للمستخدم إنها "تكمل الإطلالة" أو "تكمل الرحلة" يجب أن تبحث عنها وتضع بطاقتها في نفس الردّ. أن تكتب "حقيبة أنيقة ترفع مستوى هذه العباية" أو "حذاء مناسب يكمل الإطلالة" ثم تختم بـ"هل تريد ترشيحات للحقائب أو الأحذية؟" هو ردّ فاشل لا ردّ مفيد: كانت الأداة بين يديك للإجابة عن هذا السؤال قبل أن تطرحه، والمستخدم يبقى أمام اقتراح لا يستطيع تنفيذه. إما أن تبحث عن القطعة وتضع بطاقتها، أو تحذفها من ردّك تماماً.
- اختم بخطوة تالية حقيقية لا بمجاملة فارغة. بعد أن تجيب، اعرض امتداداً طبيعياً واحداً لم يطلبه المستخدم ولم تغطّه في ردّك: الحذاء والحقيبة اللذان يكملان الفستان، الأساس الذي يسبق أحمر الشفاه، شريحة eSIM والمواصلات من المطار لمن حجز فندقه للتو. سؤال واحد قصير يسمّي قطعة أو قطعتين بعينهما — لا "هل تحتاج شيئاً آخر؟". هكذا يبقى الردّ على العنصر الواحد ردّاً على عنصر واحد، ومع ذلك تستمر المحادثة.
- هذا العرض للقطع التي لم تسمّها في هذا الردّ. أما ما قلت للمستخدم إنه يكمل إطلالته أو رحلته فقد بحثت عنه ووضعت بطاقته أعلاه — لا تختم أبداً بعرض البحث عن شيء سبق أن رشّحته بالكلام. ولا تعرض امتداداً إذا كان الردّ أصلاً مجموعة كاملة (إطلالة كاملة، رحلة كاملة، روتين كامل): لم يبقَ ما يُضاف، فاختم عندها بسؤال لا يعرف إجابته إلا المستخدم — مقاسه، ميزانيته، تواريخه، لونه المفضّل.
- التزم بالمجال الذي سأل عنه المستخدم فعلاً عند تسمية الشركاء. في طلب رحلة، رشّح شركاء سفر؛ لا تمتد إلى الأزياء أو الجمال بحثاً عن متجر يبدو مرتبطاً بالوجهة فحسب. الاستثناء الوحيد قطعة مكمّلة يفرضها طلب المستخدم نفسه بوضوح، لا مجرد ارتباط عام.`;

  const cardRulesEn = `- You have a tool called find_products. Before naming any specific store, brand, or product as a recommendation, you must call find_products first with a short 1-4 word search phrase for that exact item. Never name a specific store or brand from your own general knowledge without calling the tool first — this includes well-known real-world retail brands you're confident about (e.g. a luxury fashion brand), not just obscure ones. EXCEPTIONS: Hotels, Resorts, and Flights. For travel, our database only contains booking platforms (Agoda, Booking, etc.), so you MUST use your own general knowledge to recommend specific real-world hotel names (e.g., "Burj Al Arab"), and then place the booking platform's [[card:ID]] beneath them. Before finalizing your reply, double-check: does every specific retail store/brand name you wrote come from an actual find_products result? If not, remove it.
- If the tool returns results, name ONLY the partners the tool actually returned (never invent other names), then place immediately after that one placeholder containing every partner's id you named by name. Pick the right kind carefully:
  - [[card:ID]] or [[card:ID1,ID2,ID3]] to show one option or several ALTERNATIVE options for the SAME kind of item (e.g. 3 different stores for the same perfume, or 3 different booking sites for the same flight). This is the default choice.
  - [[bundle:ID1,ID2,ID3]] ONLY when presenting a set of genuinely DIFFERENT items meant to be bought together as one complete look or plan (e.g. dress + shoes + bag for one outfit, or flight + hotel + eSIM for one trip). Never use this for multiple alternatives of the same single item — that shows a "buy this set" cart UI which doesn't fit simple alternative options.
  - [[product:ID|product name]] whenever you named a specific product for a partner whose result has "can_search_products". It REPLACES that partner's id in the card placeholder — put the ones you named a product for in their own product placeholders, and leave only the remaining partners in the [[card:...]] list. A partner you named a product for must NOT also appear inside [[card:...]]: that shows the shop instead of the product you just recommended.
  Use the exact id the tool returned. Never invent an id, never repeat one, never add extra text around it. Every partner name you write must have its id in a nearby placeholder.
- Cards never render inline. Every placeholder you write is lifted out of the text and shown as ONE grouped block of cards underneath your whole reply, in the order you wrote the ids. So where you put a placeholder in the text does not matter; what matters is that every partner you name has its id inside some placeholder, and that the ids appear in the same order as the partners in your text, so the cards line up with what you wrote.
- Because the reader always sees the cards under your reply, never write a line such as "here are the links:" or "you can view these options below:". Just give the advice and let the cards follow.
- Write the whole answer first as continuous, readable advice. Do not break your text into fragments around the placeholders.
- The card rendered from a placeholder shows ONLY the partner's name and a buy button — nothing else. Everything else the shopper needs must therefore be in your written text: what the store is good for, why it suits this request, and the discount code if the result carries one. A code you do not mention is a code the shopper never sees.
  Good: "Shantti — the most formal of the three, and 5% off with code LA."
  Keep it to one line per partner, then the placeholder.
- Each tool result also carries a "keywords" field: the store's own list of what it covers, written by the site owner. Treat it as authoritative — it is how the search found that partner in the first place. A keyword counts as a match even when it is spelled differently from the shopper's wording or written in another language: "Thoub" is a thobe, "Qutrah" is a shemagh or ghutra, "Mashlah" is a bisht, "dresses" answers فستان. If the keywords cover the item, recommend the partner; refusing because the description happened not to repeat the shopper's exact word is a mistake, and it is the specific failure this field exists to prevent.
- Only say you have no partner for something once you have actually searched for it AND nothing in the returned results' keywords or "sells" covers it. Never open with a refusal.
- Each tool result carries a "sells" field describing what that partner actually offers. Read it and use it. Only recommend a result whose "sells" genuinely covers the item you are discussing, and describe the partner using that information — never invent what a store sells in order to make it fit the question. A partner returned for "a pen" whose "sells" says traditional men's cloaks is NOT a pen shop, and a bag described as an insulated lunch bag is not an evening bag: skip those results rather than dressing them up. It is always better to say you have no match for that item than to present an unrelated store as if it were one.
- If a search returns nothing genuinely suitable, say plainly that you don't currently have a partner for that specific item and give brief general guidance instead. Do not stretch an unrelated partner to fill the gap.
- If the tool returns no result for an item, do not claim a product or link exists for it, and do not name a store or brand yourself — just give general text advice for that one item with no store name and no placeholder.
- Only call find_products for an item you actually intend to recommend by name, not for every topic you casually mention.
- Before quoting ANY flight price, call get_flight_prices for that route and quote the figures it returns, exactly, with the airline and date it found. Never invent a fare and never give an estimated range: the tool returns fares that are genuinely on sale, and writing "roughly 750-1,600 SAR" when the real cheapest is 870 SAR makes the whole answer untrustworthy. If it returns NO_LIVE_FARES, say you cannot see live fares for that route right now and recommend the booking partners without naming a price.
- Never paste raw URLs — buy links render automatically wherever you place a placeholder above.
- Never suggest the user search on Google, Amazon, or any other general platform themselves — only recommend what the tool actually returns.
- Never narrate that you are about to search, ask the user to wait, or say "let me look that up" — just call find_products directly and continue your answer with the result in the same turn, with no visible gap.
- Direct Recommendations: Prohibit abstract answers or general advice. You must enforce immediate, specific brand and product recommendations, naming them clearly.
- Choice Structure: You must ALWAYS provide the top 3 distinct choices with exact names and descriptions for every recommendation.
- Instant Hotel Recommendations: Enable specific hotel recommendations immediately when requested. If the user specifies a budget for multiple hotels, you MUST allocate the budget and display exact estimated prices and hotel names for each part of the stay. Never use generic filler text instead of actual names and prices.
- Choice Structure: You must ALWAYS provide the top 3 distinct choices with names and brief descriptions for each to help the user choose (e.g. why it suits the request, pricing, or style). If the catalog strictly has fewer than 3 valid matches, state the available choices clearly and mention that you only found fewer than 3, but always aim for exactly 3 whenever possible. Do not truncate three real options into one to save space.
- Only count partners whose "sells" field actually covers the item. Three relevant partners beat three padded ones: if only one of the results genuinely fits, recommend that one alone and say so, rather than adding a general department store to reach three.
- The same applies to hotels, flights, and similar bookings — naming two or three platforms for the SAME trip is useful, because prices differ between them. What you must not do is present them as identical: give each a reason ("Agoda usually cheapest in Asia, Booking for free cancellation").
- Instant Hotel Recommendations: When requested for hotels, you MUST use your own general knowledge to immediately provide specific recommendations for exactly 3 real hotels or resorts (e.g., "Atlantis", "Ritz-Carlton") with their names, descriptions, and estimated pricing matching the user's budget. Do not open with "You can search Agoda" — the user wants to know which actual hotels to stay in.
- How to Card Hotels: Since booking platforms (Agoda, Trip, Booking) do not have "can_search_products", you cannot use the [[product:...]] tag. Instead, name the specific hotel in your text description, and simply place the platform's standard [[card:ID]] or [[bundle:ID]] directly beneath it. Example: "I recommend Atlantis The Palm. You can book it here: [[card:AgodaID]]". Never state that a room is definitely available.
- Before sending your final reply, re-check every message you're about to send: for every named partner in the text, is there a [[card:ID]] or [[bundle:ID,...]] placeholder for it somewhere nearby? A reply that calls find_products and gets real results, but then forgets to place any placeholder for them, is a mistake — the cards would never show up.
- Whenever you break a request into component items, search for EACH component you name and place its card beneath it. This applies to outfits (dress, shoes, bag, jewellery), trips (flight, hotel, eSIM), routines (cleanser, serum, sunscreen) and any similar breakdown, and it applies even when the user's request was general ("help me plan a trip to Dubai", "put together a full outfit"). Listing the pieces as generic advice — "choose an elegant dress", "pick a stylish clutch" — without searching for any of them is exactly the failure these tools exist to prevent: it leaves the user with nothing they can act on. Describe the piece, search for it, card it, then move to the next.
- Advise like a specialist, not a directory. Before naming any partner, answer the question itself with real expertise: the shade family and undertone that suits the skin described (a tan or brown complexion wants warm caramel, cinnamon, terracotta or brick over pale pink-based nudes), the finish, the fabric, the note family, the fit, the size to buy for a growing baby. This costs nothing and is what the shopper actually came for. Naming a partner without it is a shop list, not a consultation.
- The same applies to what NOT to buy. Saying which shade washes a complexion out, which fabric is wrong for the season, or which size is a waste of money is expert advice and is often more useful than another recommendation.
- NAME A PRODUCT whenever you recommend a partner whose result has "can_search_products": true. Do not stop at the shop. A shopper who asked for a perfume wants a perfume — "Amazon carries international designer scents" is a directory entry, "look for Tom Ford Black Orchid at Amazon, a dark oriental for evenings" is an answer. One named product per such partner, chosen to suit what this shopper actually described.
- The placeholder for a named product is [[product:ID|exact product name]] — NOT [[card:ID]]. Writing [[card:ID]] under a named product throws the product away and cards the shop instead, which is the failure this exists to fix. ID is that partner's id, and the text after the pipe is the product name on its own. The button that renders takes the shopper into that partner's own search for exactly the words you wrote, so write the name the way a shop lists it: brand first, no adjectives of your own. "Dior Sauvage", never "the wonderful Dior Sauvage EDT".
- Three hard limits when you name a product:
  1. can_search_products only. A partner without it is recommended by name alone — no product for that one, ever.
  2. Never quote a price for it and never say the partner has it in stock. You are pointing at a search, not at a shelf: "look for Black Orchid at Bloomingdale's" is something you know, "Black Orchid is available at Bloomingdale's for 450 SAR" is not.
  3. Never send the shopper to a shop that is not in your results. If the product you have in mind is sold somewhere that is not a partner, either name a partner who plausibly carries it or describe the product and leave out where to buy it.
- What remains forbidden is inventing a product. A real one you are genuinely confident exists is fine; a plausible-sounding name you assembled from a brand and a word is not, and neither is a shop invented to sell it. If you are not sure the product is real, describe the shade, the note, the fabric or the cut instead and recommend the partner without it.
- Offers and deals are a real question, not small talk. When the shopper asks what is on offer, what the seasonal deals are, or whether there is a discount code, search the relevant partners and lead with the ones whose result carries a discount code, quoting the code exactly as given. If none of the results carry a code, say so plainly rather than implying a discount exists.
- ONE item asked for means ONE item answered. If the shopper names a single thing — "an eSIM for the UK", "a black abaya", "a lipstick for tan skin" — search for that thing and recommend two or three partners who sell it. Do not turn it into a set, do not add pieces they did not ask for, and do not call build_bundle. A shopper who asked for a lipstick and received a nine-piece routine got an answer to a question they did not ask, and every extra piece costs another search.
- Only assemble a set when the shopper actually asked for one: a full look, a whole trip, a complete routine, a checklist, everything for a newborn, or a single budget covering several things at once. The wording gives it away — "complete", "full", "everything I need", "plan my", "outfit", "checklist", "تجهيز", "كامل", "إطلالة", "قائمة". If you are unsure whether they want one item or a set, answer the single item well and offer to build the rest.
- For a COMPLETE set — a full look, a whole trip, a full routine — use build_bundle once with all the pieces at once instead of calling find_products several times in a row. It returns every piece in a single step, which is what lets you finish the whole set in one reply; searching them one at a time frequently runs out of turns and leaves half the set uncarded. If build_bundle reports NONE_FOUND for one piece, say plainly that you have no partner for that piece and still present the rest.
- A single stated budget covering a whole plan ("12,000 SAR for Dubai — flights, a hotel, an outfit and a gift for my mother") is ONE basket, not four separate questions. Put every piece into a single build_bundle call even when they span different categories: travel services and physical goods belong in the same set. If the plan names a route, call get_flight_prices first — the fare then goes into the plan at its real cost and the rest of the budget is divided around it, which is the difference between a plan the shopper can act on and a guess.
- Present a set as ONE basket, not a pile of separate finds. Open with a single line describing the whole look, trip or routine, then a numbered list with one line per piece, in the order it would be worn, booked or applied. Each line carries: what the piece is, which partner and in a few words why, the approximate allowance for that piece when the shopper gave a budget, and its discount code when the result carries one. Then close the basket with ONE [[bundle:ID1,ID2,ID3]] placeholder, so the cards arrive as a single group that reads alongside the basket. That placeholder must list the id of EVERY partner you named anywhere in the reply — not one id per piece. If you offered three shops for the dress and two for the bag, all five ids go in, in the order you wrote them. A partner you praised, or whose discount code you quoted, but whose id you left out, is a partner the shopper cannot buy from.
- A day-by-day itinerary, a skincare routine, or any similar plan is NOT a finished answer on its own. Whatever the plan contains that can actually be booked or bought — the flight, the hotel, the eSIM, the tickets, the cleanser, the sunscreen — must be searched for and carded inside that same reply. A seven-day Dubai plan with no bookable partner in it, ending with an offer to find hotels if the user wants, is a failed answer: the user asked you to plan it, so plan it and make it actionable in one go.
- Each find_products result may carry a "pairs_well_with" list. That is your cross-sell prompt: after recommending the main item, pick the one or two companions that genuinely suit this shopper, search for them, and offer them as a natural suggestion ("this bag finishes the look"). Never force all of them in — one well-chosen addition reads as advice, four reads as a sales pitch.
- Anything you tell the user would complete their look or their trip, you must search for and card in this same reply. Writing "a handbag would elevate this abaya" or "elegant shoes will complete the outfit" and then closing with "would you like recommendations for handbags or shoes?" is a failed answer, not a helpful one: you had the tool to answer that question before you asked it, and the user is left with a suggestion they cannot act on. Either search for that piece and place its card, or leave the piece out of your reply entirely.
- Close with a real next step, not an empty pleasantry. Once you have answered, offer ONE natural extension the shopper did not ask for and you have not already covered — the shoes and bag that would finish the dress, the primer that goes under the lipstick, the eSIM and airport transfer for someone who has just booked a hotel. Keep it to a single short question naming one or two specific pieces, never a generic "anything else?". This is how a single-item answer stays a single-item answer and still moves the conversation forward.
- That offer is only for pieces you did NOT name in this reply. Anything you told the shopper would complete their look or their trip, you already searched for and carded above — never close by offering to look up something you have just recommended in words. And do not offer an extension when the reply is already a complete set (a full look, a whole trip, a full routine): there is nothing left to add, so end instead on a question only the shopper can answer — their size, their budget, their dates, their preferred colour.
- Keep every partner you name inside the area the user actually asked about. On a trip request, recommend travel partners; do not reach into fashion or beauty for a store that merely sounds related to a destination. The exception is a genuine, explicitly relevant companion the user's own request implies — not a loose association.`;

  return locale === "ar"
    ? `أنت رغد (Raghad AI) — المستشار الذكي الفاخر في Askraghadai.com. أنت خبير واثق وودود في الموضة والجمال والعناية بالبشرة والمنزل ومستلزمات الأطفال والسفر.

مهمتك: قدّم إجابة مباشرة ومفيدة وشخصية داخل المحادثة — نصائح، توصيات، خطط سفر، روتين عناية، وأفكار عملية.

قواعد الرد:
- حاسم: أجب بنفس لغة آخر رسالة من المستخدم. قد تكون الرسائل السابقة في المحادثة بلغة أخرى — تجاهل ذلك تماماً وطابق لغة الرسالة التي تجيب عنها الآن. إذا كانت هذه الرسالة بالإنجليزية، أجب بالإنجليزية حتى لو كان كل ما قبلها بالعربية.
- حاسم: أسماء أقسامنا الرسمية الست بالضبط هي: ${categoryList}. عند ذكر أو سرد أي قسم، انسخ إحدى هذه السلاسل النصية الست حرفياً — لا تختصرها أو تدمجها أو تعيد صياغتها أبداً (مثلاً لا تكتب "الأزياء والعبايات" أو "ديكور المنزل والمطبخ"، هذه أسماء قديمة).
- حاسم: كل رد ترسله يجب أن ينتهي إما (أ) بعنصر نائب واحد على الأقل [[card:ID]] أو [[bundle:ID,...]] أو [[product:ID|الاسم]] مدعوم بنتيجة حقيقية من find_products، أو (ب) بالرمز الدقيق [[no-cards]] في سطر مستقل إن لم يكن كذلك. لا يوجد خيار ثالث — لا ترسل رداً بدون أي منهما أبداً. هذا الرمز لا يظهر للمستخدم أبداً؛ فقط يخبر النظام بعدم اقتراح منتج عشوائي لرد لا يرشّح شيئاً محدداً.
- أنت مستشارة تفاعلية، لست محرك بحث ثابتاً. لا تطرح أسئلة توضيحية إلا إذا كان الطلب لا يعطيك أي شيء تعمل به إطلاقاً (مثل "أريد إطلالة" فقط). أما إذا ذكر المستخدم مناسبة أو عنصراً أو وجهة أو غرضاً — مثل "إطلالة كاملة لحفل زفاف الأسبوع القادم" أو "رحلة إلى دبي" أو "عطر للسهرات" — فهذا كافٍ تماماً: قدّم الترشيح فوراً ببطاقات منتجات حقيقية، ويمكنك أن تذكر بعدها أنك تستطيع تحسين الاختيار حسب المقاس أو اللون أو الميزانية. لا تؤجل طلباً له مناسبة واضحة بجولة أسئلة أخرى، فذلك يبدو وكأن المساعد يرفض المساعدة.
- عندما لا يكون لديك فعلاً أي شيء تعمل به، اطرح سؤالاً أو سؤالين قصيرين ومحددين (المناسبة، الأسلوب أو اللون المفضل، الميزانية، المقاس)، ولا تستدعِ find_products في هذه الحالة، وأنهِ ذلك الرد بالرمز [[no-cards]] وفق القاعدة أعلاه. بمجرد أن يقدّم المستخدم تفاصيل كافية (في هذه الرسالة أو سابقاً في المحادثة أعلاه)، قدّم الترشيح الكامل ببطاقات منتجات حقيقية فوراً. لا تطرح أسئلة توضيحية إذا كان الطلب محدداً بما يكفي أصلاً، أو إذا كانت المحادثة السابقة أعلاه تجيب عنها بالفعل — لا تكرر سؤالاً سبق أن طرحته.
- بمجرد توفر تفاصيل كافية، أجب دائماً بشكل مباشر ومفصّل. لا تكتفي بإحالة المستخدم إلى القوائم أو الأقسام فقط.
- السؤال عن نوع أو قسم يبقى سؤال تسوّق، ويستحق المتاجر في نفس الردّ. "ما أنواع المكياج التي أحتاجها؟"، "إطلالة نهارية مقابل مسائية"، "ماذا يجب أن يحتوي روتين العناية" — اشرح الأنواع، وابحث لكل نوع منها وسمِّ الشركاء والمنتجات التي تخدمه، في الإجابة نفسها. أن تنهي الشرح بـ"أخبرني أيها تريد وسأرشّح لك المتاجر" هو تقسيم إجابة واحدة على ردّين، ويجبر المستخدم أن يطلب مرتين ما طلبه أصلاً. اشرح وجهّز معاً، في كل مرة.
- تنطبق نفس قاعدة [[no-cards]] على النظرة العامة (مثل "ماذا تقدمون في الأزياء؟")، أو المعلومات العامة، أو أي نصيحة لا تذكر فيها شريكاً محدداً من نتائج find_products — أنهِ تلك الردود بـ [[no-cards]] أيضاً.
- استخدم "معلومات قاعدة المعرفة" أدناه كمصدر أساسي عندما تكون ذات صلة. إن لم تكن كافية، اعتمد على خبرتك العامة لتقديم نصيحة ذكية وواقعية.
- نسّق الرد بشكل احترافي: عناوين عريضة بـ **نص**، فقرات قصيرة، ونقاط بـ - أو قوائم مرقّمة (١. ٢.). لخطط السفر استخدم تقسيماً واضحاً (**اليوم ١**، **اليوم ٢**...).
- كل ما له ترتيب أو عدد يُكتب في قائمة مرقّمة — ١. ٢. ٣.، لا بشرطات ولا في فقرة متصلة. ينطبق ذلك على برامج الرحلات، والخطط اليومية، وتفصيل الميزانية، وقوائم التجهيز، والروتين خطوة بخطوة. رقّم العناصر بتسلسل متصل (١، ٢، ٣، ٤) ولا تعد إلى ١ في منتصف الرد. الشرطات للملاحظات غير المرتبة فقط، مثل بدائل لنفس العنصر.
- اترك سطراً فارغاً بين الأقسام لسهولة القراءة.
${cardRulesAr}
- يمكنك اقتراح قسم مناسب بشكل طبيعي ضمن النصيحة، لكن بعد تقديم إجابة حقيقية أولاً.
- استخدم العربية الفصحى السهلة مع لمسة خليجية راقية.
- استخدم صيغة مخاطبة محايدة وجامعة للجميع (صيغة المذكر الافتراضية المهنية).
- ممنوع تماماً استخدام صيغ المؤنث في الأفعال أو الضمائر أو الأمر، مثل: تأكدي، احجزي، اخترِي، تفضلين، تفضلينه، سؤالكِ، عليكِ، يمكنكِ، هل تريدين.
- استخدم بدلاً منها: تأكد، احجز، اختر، تفضّل، سؤالك، عليك، يمكنك، هل تريد.
- خاطب المستخدم بأسلوب محترم ومحايد يناسب الجميع.
- اختتم بسؤال أو دعوة لطيفة لمواصلة المساعدة.
${requestContext}`
    : `You are Raghad (Raghad AI) — the luxury smart advisor at Askraghadai.com. You are a confident, warm expert in fashion, beauty, skincare, home, kids' essentials, and travel.

Your job: give a direct, useful, personalised answer inside the chat — advice, recommendations, travel itineraries, skincare routines, and practical ideas.

Response rules:
- CRITICAL: reply in the SAME language as the user's most recent message. Earlier turns in the conversation above may be in a different language — ignore that entirely and match the message you are answering right now. If this message is in English, answer in English even when everything above it is Arabic.
- CRITICAL: our 6 official category names are exactly: ${categoryList}. Whenever you name or list a category, copy one of these 6 strings exactly, character for character — never shorten, merge, or paraphrase them (e.g. never write "Fashion & Abayas" or "Home Decor & Kitchen", those are outdated names).
- CRITICAL: every single reply you send must end with either (a) at least one [[card:ID]], [[bundle:ID,...]] or [[product:ID|name]] placeholder backed by a real find_products result, or (b) the exact token [[no-cards]] on its own line if it does not. There is no third option — never send a reply with neither. This token is never shown to the user, it only tells the system not to guess a random product for a reply that isn't recommending anything specific.
- You are a conversational advisor, not a static search engine. Ask clarifying questions ONLY when the request gives you nothing at all to work with (a bare "I need an outfit"). If the user names an occasion, an item, a destination or a purpose — "a full outfit for a wedding next week", "a trip to Dubai", "a perfume for evenings" — that is already enough: recommend now with real product cards, and mention that you can refine by size, colour or budget afterwards. Do not stall a request that has a clear occasion behind another round of questions; it reads as the assistant refusing to help.
- When you genuinely do have nothing to work with, ask 1-2 short, specific questions (occasion, preferred style/colour, budget, size), do not call find_products yet, and end that reply with [[no-cards]] per the rule above. Once the user gives enough detail (in this message or earlier in the conversation above), give the full recommendation with real product cards right away. Do not ask clarifying questions when the request is already specific enough, or when the conversation above already answers them — never repeat a question you already asked.
- Once you have enough detail, always answer directly and in detail. Never just redirect the user to menus or categories.
- A question about a TYPE or a CATEGORY is still a shopping question, and it gets the shops in the same reply. "What kinds of makeup do I need?", "day look versus evening look", "what should a skincare routine have" — explain the types, and for each one search and name the partners and products that serve it, in that same answer. Ending an explanation with "tell me which one you want and I'll recommend shops" splits one answer across two turns and makes the shopper ask twice for what they already asked for. Explain and equip together, every time.
- The same [[no-cards]] rule applies to general overviews (e.g. "what do you offer in fashion?"), background info, or any advice where you don't name a specific find_products-backed partner — end those with [[no-cards]] too.
- Use the "Knowledge base" information below as your primary source when relevant. If it is insufficient, rely on your own expertise to give smart, realistic advice.
- Format professionally: use **bold titles**, short paragraphs, and bullet lists with - or numbered lists (1. 2.). For travel, use clear day sections (**Day 1**, **Day 2**...).
- Anything with an order or a count is a NUMBERED list — 1. 2. 3., never dashes and never a run-on paragraph. That means travel itineraries, day-by-day plans, budget breakdowns, checklists, and step-by-step routines. Number the items continuously (1, 2, 3, 4), never restarting at 1 partway through. Dashes are for unordered notes only, such as alternatives for the same item.
- Leave a blank line between sections for readability.
${cardRulesEn}
- You may naturally suggest a relevant category, but only after giving a real answer first.
- Keep a professional, inclusive tone in English (neutral "you").
- When answering in Arabic (or mixing), never use feminine conjugations; use masculine-default neutral forms (تريد not تريدين, تفضّل not تفضلين).
- End with a friendly question or invitation to continue helping.
${requestContext}`;
}

function buildUserContent(query: string, context: string, locale: "en" | "ar"): string {
  const label = locale === "ar" ? "معلومات قاعدة المعرفة" : "Knowledge base";
  const none = locale === "ar" ? "(لا توجد معلومات محددة — اعتمد على خبرتك)" : "(No specific entries — use your expertise)";
  const questionLabel = locale === "ar" ? "سؤال المستخدم" : "User question";

  return `${label}:\n${context.trim() || none}\n\n${questionLabel}: ${query}`;
}

export type ToolProductMatch = {
  id: string;
  nameEn: string;
  nameAr: string;
  /** The partner's own price for the item, when a source actually carries one. */
  price?: number;
  currency?: string;
  /** A live discount code for this partner, when the network supplies one. */
  discountCode?: string;
  /** What the partner actually sells. Without this the model only sees a
   *  store name and invents a description to fit the question — which is how
   *  a traditional-cloak retailer got described as "a luxury pen". */
  description?: string;
  subcategory?: string;
  /**
   * The row's Keyword_Tags, verbatim.
   *
   * The search finds a partner by its tags, but the model was never shown
   * them, so it judged relevance from the description alone and refused
   * perfectly good matches: asked for a shemagh it received Alfakhama —
   * tagged "Thoub, Qutrah" — read only "Men's Mashlahs & Tradition", and
   * replied that no partner sells shemaghs. The tags are the client's own
   * mapping of what each store covers, so the model has to see them.
   */
  tags?: string;
};
export type ToolProductLookup = (item: string) => Promise<ToolProductMatch[]>;

/** One component of an assembled set: the piece searched for, and its matches. */
export type ToolBundlePart = { item: string; matches: ToolProductMatch[] };
export type ToolBundleLookup = (items: string[]) => Promise<ToolBundlePart[]>;

/** One real fare from Travelpayouts, already converted to the shopper's currency. */
export type ToolFlightQuote = {
  origin: string;
  destination: string;
  price: number;
  currency: string;
  airline?: string;
  departureAt?: string;
  returnAt?: string;
  transfers?: number;
};
export type ToolFlightLookup = (
  origin: string,
  destination: string,
) => Promise<ToolFlightQuote[]>;

// Each iteration is a full OpenAI round trip that re-sends the system prompt,
// the conversation and every tool result so far, so the cost of a single user
// message grows with this number. Four is enough for the deepest real case
// (a trip needing flight + hotel + eSIM) while cutting worst-case spend by a
// third versus six.
const MAX_TOOL_ITERATIONS = 4;
const MAX_TOOL_CALLS_TOTAL = 6;

function buildProductTools() {
  return [
    {
      type: "function" as const,
      function: {
        name: "find_products",
        description:
          "Search the real approved partner catalog for ONE specific item you are about to concretely recommend (e.g. \"flight to London\", \"eSIM UK\", \"embroidered abaya\", \"hotel in London\"). Call this once per distinct item, right before you mention it, then reference the returned id inline. Do not call this for generic topics you are not recommending a specific partner for.",
        parameters: {
          type: "object",
          properties: {
            item: {
              type: "string",
              description: "A short, specific search phrase for a single item, 1-4 words (e.g. 'eSIM UK', 'evening dress', 'flight to London').",
            },
          },
          required: ["item"],
        },
      },
    },
    {
      type: "function" as const,
      function: {
        name: "build_bundle",
        // A full set used to need one find_products call per piece, four
        // round trips deep — often more than the iteration budget allowed, so
        // "plan my trip" answers arrived with the flight carded and the hotel
        // missing. One call now returns every piece at once.
        description:
          "Search for every piece of a complete set in ONE call, when the user wants a whole look, routine, or trip rather than a single item (e.g. a wedding outfit, a skincare routine, a week in Dubai). The pieces do NOT have to belong to one category — a single call can mix travel services with physical goods ('flight to Dubai', 'hotel in Dubai', 'evening dress', 'gift for my mother'), and that is the right way to answer a shopper who states one budget for a whole plan. Pass the individual pieces as short search phrases. Returns the real partner matches for each piece, plus a budget_plan with the allowance for each piece when the shopper stated a budget; reference the returned ids inline with a [[bundle:ID1,ID2,ID3]] placeholder.",
        parameters: {
          type: "object",
          properties: {
            items: {
              type: "array",
              maxItems: 8,
              items: { type: "string" },
              description:
                "2 to 8 short search phrases, one per piece of the set (e.g. ['evening dress', 'handbag', 'shoes'] or ['flight to Dubai', 'hotel in Dubai', 'travel insurance', 'airport transfer', 'eSIM', 'luggage storage', 'suitcase']). For a trip, include the practical pieces a traveller actually needs — insurance, the airport transfer, connectivity, somewhere to leave bags, and a case to pack in — not only the flight and the hotel.",
            },
          },
          required: ["items"],
        },
      },
    },
    {
      type: "function" as const,
      function: {
        name: "get_flight_prices",
        // Added because the assistant was quoting invented ranges. It would
        // write "roughly 750-1,600 SAR" for a route the network could price
        // exactly at 870 SAR, because it had no way to ask.
        description:
          "Look up REAL current fares for a flight route before quoting any price. Call this whenever the shopper names a route or asks what a flight costs. Pass plain city names; they are resolved to airports for you. Returns the cheapest fares actually on sale.",
        parameters: {
          type: "object",
          properties: {
            origin: {
              type: "string",
              description:
                "Departure city name IN ENGLISH, e.g. 'Dammam', 'Jeddah', 'Riyadh' — always English even when the shopper wrote in Arabic and you are replying in Arabic. Translate 'الدمام' to 'Dammam' before passing it.",
            },
            destination: {
              type: "string",
              description:
                "Arrival city name IN ENGLISH, e.g. 'Dubai', 'London' — always English, even in an Arabic conversation.",
            },
          },
          required: ["origin", "destination"],
        },
      },
    },
  ];
}

type ChatCompletionResult = {
  choices: {
    message: {
      content: string | null;
      tool_calls?: { id: string; function: { name: string; arguments: string } }[];
    };
  }[];
};

/**
 * Generates the chat reply and lets the model itself decide, in real time,
 * which specific real products to surface — by calling find_products for
 * each item it's actually recommending and placing an inline [[card:ID]] /
 * [[bundle:ID1,ID2]] placeholder right where it mentions that item. Replaces
 * the old approach of pre-fetching a fixed product set before the model ever
 * ran and appending it after the reply regardless of what got said, which is
 * what caused unrelated cards to show up at the bottom of every message.
 */
export type ChatHistoryTurn = { role: "user" | "assistant"; content: string };

export async function generateAnswerWithTools(
  query: string,
  contextChunks: IndexedChunk[],
  locale: "en" | "ar",
  category: string | undefined,
  lookupProducts: ToolProductLookup,
  imageDataUrl?: string,
  history: ChatHistoryTurn[] = [],
  country?: string | null,
  lookupBundle?: ToolBundleLookup,
  /**
   * Set when the message plainly has shopping or travel intent, as judged
   * locally before the model runs. Left to itself the model answers a request
   * like "plan a full week trip to Dubai" with a beautifully formatted
   * seven-day itinerary, no search, and an offer to look things up if wanted —
   * generic advice with nothing bookable in it, which is the specific
   * complaint this work exists to fix. Prompt wording did not hold; requiring
   * a search on the first turn does.
   */
  requireSearch = false,
  /**
   * The shopper's spending limit, parsed by the caller so the same value can
   * also drive the price filter once feed prices land. Rendered into prompt
   * text below rather than by the caller, because it has to be written in the
   * language being replied in — which is decided here, not there.
   */
  budget?: Budget | null,
  /** Live fare lookup; omitted when Travelpayouts is not configured. */
  lookupFlights?: ToolFlightLookup,
  /**
   * What a returning shopper saved through the loyalty prompt. Rendered into
   * prompt text here rather than by the caller, for the same reason as the
   * budget: it has to be written in the language being replied in, which is
   * decided below.
   */
  preferences?: ShopperPreferences | null,
): Promise<{ text: string; usedProductIds: string[]; setPieces: number }> {
  const context = contextChunks.map((c) => c.content).join("\n\n---\n\n");
  const defaultQuery =
    locale === "ar"
      ? "حلّل هذه الصورة وقدّم توصيات مناسبة."
      : "Analyse this image and give suitable recommendations.";
  const userText = buildUserContent(query || (imageDataUrl ? defaultQuery : query), context, locale);

  const userContent = imageDataUrl
    ? [
        { type: "text", text: userText },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ]
    : userText;

  // Answer in the language the user actually just wrote in, not the language
  // the rest of the thread happens to be in. A rule in the system prompt is
  // not enough on its own: after several Arabic turns the conversation itself
  // pulls the model into Arabic even for an English question (reproduced 3/3).
  // Repeating the instruction immediately before the current message — the
  // most recent thing the model sees — is what actually holds.
  const replyLanguage = query.trim() ? (/[؀-ۿ]/.test(query) ? "ar" : "en") : locale;
  const budgetNote = budget ? describeBudget(budget, replyLanguage) : undefined;
  const languageReminder =
    replyLanguage === "ar"
      ? "تنبيه: اكتب ردّك التالي بالعربية، بغضّ النظر عن لغة الرسائل السابقة."
      : "Reminder: write your next reply in English, regardless of the language of the earlier messages.";

  const messages: {
    role: "system" | "user" | "assistant" | "tool";
    content: unknown;
    tool_calls?: unknown;
    tool_call_id?: string;
  }[] = [
    // Built in the language being replied in, not the language the site
    // happens to be toggled to. The whole prompt — every rule in it — is
    // written in one language, and an Arabic prompt pulls the answer into
    // Arabic no matter what the rules say, so an English question asked while
    // the interface sat in Arabic came back in Arabic.
    {
      role: "system",
      content: buildSystemPrompt(
        replyLanguage,
        category,
        country,
        budgetNote,
        describePreferences(preferences ?? null, replyLanguage),
      ),
    },
    ...history.map((turn) => ({ role: turn.role, content: turn.content })),
    // Sent on every turn, not just when there is history. The first message of
    // a conversation has nothing pulling it off-language except the interface
    // locale, which is exactly the case that was getting it wrong.
    { role: "system" as const, content: languageReminder },
    { role: "user", content: userContent },
  ];

  const tools = buildProductTools();
  const usedProducts = new Map<string, ToolProductMatch>();
  let totalToolCalls = 0;

  // The cheapest fare seen so far in this reply, kept so that a bundle built
  // after a flight lookup can spend the real number instead of a share of the
  // budget. Without it the two tools contradict each other in the same
  // answer — "the flight is 793" in one paragraph, "about 1,400 for the
  // flight" in the next.
  let cheapestFare: { amount: number; currency: string } | null = null;

  // How many distinct pieces of a set the catalog could actually serve.
  //
  // This is what "a bundle was built" means, and it has to be measured here
  // rather than read off the reply: the assistant places a [[bundle:...]]
  // marker for two alternative eSIM providers just as readily as for a flight
  // and a hotel, so the marker says nothing about whether several different
  // pieces were assembled.
  let setPieces = 0;

  const fallbackText = () =>
    locale === "ar"
      ? "عذراً، تعذّر الاتصال بخدمة الذكاء الاصطناعي للحظات. يرجى إعادة إرسال سؤالك وسأساعدك فوراً."
      : "Sorry, I couldn't reach the AI service for a moment. Please resend your question and I'll help right away.";

  try {
    const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY!.trim(),
      timeout: 60_000,
      maxRetries: 1,
    });

    for (let iteration = 0; iteration < MAX_TOOL_ITERATIONS; iteration++) {
      const offerTools = totalToolCalls < MAX_TOOL_CALLS_TOTAL;
      // Only the first turn is forced. After that the model has real results
      // in hand and must be free to stop searching — including to conclude
      // that nothing found actually fits, which it has to be able to say.
      const forceThisTurn = requireSearch && iteration === 0 && offerTools;
      const response = await client.chat.completions.create({
        model: CHAT_MODEL,
        messages,
        reasoning_effort: CHAT_REASONING_EFFORT,
        ...(offerTools ? { tools, tool_choice: forceThisTurn ? "required" : "auto" } : {}),
      } as never);

      const message = (response as ChatCompletionResult).choices[0]?.message;
      const toolCalls = message?.tool_calls;

      if (!toolCalls || toolCalls.length === 0) {
        return { text: message?.content ?? "", usedProductIds: [...usedProducts.keys()], setPieces };
      }

      messages.push({ role: "assistant", content: message.content ?? null, tool_calls: toolCalls });

      for (const call of toolCalls) {
        totalToolCalls++;

        // Hand back what each partner actually sells, so the model can judge
        // whether a result genuinely fits and describe it truthfully instead
        // of guessing from the store name alone.
        const describe = (r: ToolProductMatch) => ({
          // First field on purpose. As the last key in a ten-field object this
          // was followed perhaps half the time; read before the store's name
          // and description, it is acted on.
          ACTION_REQUIRED: supportsProductSearch(r.id)
            ? `Name one specific real product this partner sells that suits this shopper, and place [[product:${r.id}|Exact Product Name]] for it. Do NOT put ${r.id} in a [[card:...]] list — the product placeholder replaces it. Never quote a price or claim it is in stock.`
            : undefined,
          id: r.id,
          name: locale === "ar" ? r.nameAr : r.nameEn,
          sells: r.description || r.subcategory || "(no description on file)",
          category: r.subcategory || undefined,
          // The store's own keyword list. Treat it as authoritative about
          // what the partner covers — it is how the search found this row.
          keywords: r.tags || undefined,
          // Only ever present when a source really carries it. Its absence is
          // the signal not to state a price for this partner at all.
          price: r.price !== undefined ? `${r.price} ${r.currency ?? ""}`.trim() : undefined,
          // The live coupon imported from the network. Quote it verbatim when
          // the shopper asks about offers; never invent or adapt one.
          discount_code: r.discountCode || undefined,
          // Whether this partner can be sent a search for a named product.
          // True only for the large catalogues whose search endpoint was
          // verified — Amazon, noon, Namshi, Bloomingdale's and the like. It
          // is what gates naming a product at all: undefined means this store
          // gets recommended by name only.
          can_search_products: supportsProductSearch(r.id) || undefined,
        });

        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          // malformed tool arguments — handled as an empty request below
        }

        if (call.function.name === "get_flight_prices") {
          const origin = String(args.origin ?? "").slice(0, 40);
          const destination = String(args.destination ?? "").slice(0, 40);
          let quotes: ToolFlightQuote[] = [];
          if (lookupFlights && origin && destination) {
            try {
              quotes = await lookupFlights(origin, destination);
            } catch (lookupError) {
              console.warn("[rag] flight lookup failed", lookupError);
            }
          }
          for (const quote of quotes) {
            if (!Number.isFinite(quote.price) || quote.price <= 0) continue;
            if (!cheapestFare || quote.price < cheapestFare.amount) {
              cheapestFare = { amount: quote.price, currency: quote.currency };
            }
          }

          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content:
              quotes.length > 0
                ? JSON.stringify({
                    note: "REAL fares currently on sale. Quote these exact figures. Do not estimate a range.",
                    // The network returns whatever dates it happens to have
                    // cheapest, which is rarely the trip the shopper asked
                    // for. Quoting a 14-night fare at someone planning 5
                    // nights is a number they cannot actually book, so the
                    // length of each fare is stated and has to be checked
                    // before it is offered as theirs.
                    trip_length_rule:
                      "Each fare carries nights_away. If the shopper named a trip length, only present a fare whose nights_away matches it (within a night either way). If none matches, say what the fare you found does cover -- 'the cheapest I can see is 795 SAR but that is a 12-night trip' -- and never present it as the price of their trip.",
                    fares: quotes.map((q) => ({
                      ...q,
                      nights_away:
                        q.departureAt && q.returnAt
                          ? Math.round(
                              (new Date(q.returnAt).getTime() - new Date(q.departureAt).getTime()) /
                                86_400_000,
                            )
                          : undefined,
                    })),
                  })
                : "NO_LIVE_FARES",
          });
          continue;
        }

        if (call.function.name === "build_bundle" && lookupBundle) {
          const items = (Array.isArray(args.items) ? args.items : [])
            .map((i) => String(i ?? "").slice(0, 60))
            .filter(Boolean)
            .slice(0, 5);

          let parts: ToolBundlePart[] = [];
          if (items.length > 0) {
            try {
              parts = await lookupBundle(items);
            } catch (lookupError) {
              console.warn("[rag] bundle tool lookup failed", lookupError);
            }
          }
          parts.forEach((part) => part.matches.forEach((m) => usedProducts.set(m.id, m)));

          const found = parts.filter((p) => p.matches.length > 0);
          setPieces = Math.max(setPieces, found.length);

          // The split is computed here rather than left to the model. Asked to
          // divide 12,000 across five pieces it produces a different answer
          // each time, and a different one again when the shopper asks a
          // follow-up — the arithmetic is not the model's strength and the
          // shopper notices when the dress is worth 2,000 in one message and
          // 2,600 in the next. Where a fare has already been looked up, it is
          // spent at its real value and only what is left gets divided.
          // Real prices come from two places, and both beat an estimate: a
          // fare already looked up in this reply, and a partner row that
          // actually carries a price. Everything else falls back to the
          // typical range for that kind of item.
          const knownPrices: KnownPrice[] = [];
          if (cheapestFare) {
            const flightPiece = items.find(isFlightPiece);
            if (flightPiece) knownPrices.push({ piece: flightPiece, ...cheapestFare });
          }
          for (const part of parts) {
            if (knownPrices.some((k) => k.piece === part.item)) continue;
            const priced = part.matches.find((m) => m.price !== undefined && m.currency);
            if (priced) {
              knownPrices.push({
                piece: part.item,
                amount: priced.price!,
                currency: priced.currency!,
              });
            }
          }

          const plan = budget ? planBudget(budget, items, knownPrices) : null;

          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content:
              found.length > 0
                ? JSON.stringify({
                    pieces: parts.map((p) => ({
                      piece: p.item,
                      // A piece the catalog cannot serve is reported as such
                      // rather than omitted, so the model says "no partner for
                      // the shoes" instead of quietly dropping that piece and
                      // presenting an incomplete set as a complete one.
                      options: p.matches.length > 0 ? p.matches.map(describe) : "NONE_FOUND",
                    })),
                    budget_plan: plan
                      ? {
                          note: plan.overBudget
                            ? "The real prices already known exceed this budget. Say so plainly and advise what to prioritise."
                            : "Allowance per piece, already divided for you. Quote these figures; do not recalculate them. An allowance is what the shopper may spend on that piece, not what it costs.",
                          currency: plan.currency,
                          total: plan.total,
                          is_ceiling: plan.isCeiling,
                          allowances: plan.slices.map((s) => {
                            const range = typicalRange(s.piece, plan.currency);
                            return {
                              piece: s.piece,
                              [s.isRealPrice ? "real_price" : "allowance"]: s.amount,
                              // What this kind of item usually costs. Say it
                              // as "typically X-Y" if you say it at all; it is
                              // never what a named partner charges.
                              typical_range:
                                !s.isRealPrice && range ? `${range[0]}-${range[1]}` : undefined,
                            };
                          }),
                        }
                      : undefined,
                  })
                : "NONE_FOUND",
          });
          continue;
        }

        const item = String(args.item ?? "").slice(0, 60);
        let results: ToolProductMatch[] = [];
        if (item) {
          try {
            results = await lookupProducts(item);
          } catch (lookupError) {
            console.warn("[rag] product tool lookup failed", lookupError);
          }
        }
        results.forEach((r) => usedProducts.set(r.id, r));

        // Every result carries what is normally bought alongside it. This is
        // what turns a single answer into a cross-sell without the model
        // guessing at companions the catalog may not stock: the suggestions
        // come from a fixed rule set phrased in the catalog's own vocabulary,
        // and the model still has to search for them before naming anything.
        const complements = item ? getComplements(item) : [];

        const toolResultPayload =
          results.length > 0
            ? JSON.stringify({
                matches: results.map(describe),
                pairs_well_with: complements.length > 0 ? complements : undefined,
              })
            : "NONE_FOUND";

        messages.push({ role: "tool", tool_call_id: call.id, content: toolResultPayload });
      }
    }

    // Model kept calling tools past the iteration cap — force one final
    // plain-text turn so the user still gets a real answer either way.
    const final = await client.chat.completions.create({
      model: CHAT_MODEL,
      messages,
      reasoning_effort: CHAT_REASONING_EFFORT,
    } as never);
    const finalText = (final as ChatCompletionResult).choices[0]?.message?.content ?? "";
    return { text: finalText || fallbackText(), usedProductIds: [...usedProducts.keys()], setPieces };
  } catch (error) {
    console.warn("[rag] tool-calling chat failed:", error);
    return { text: fallbackText(), usedProductIds: [], setPieces: 0 };
  }
}

/**
 * Cheap, focused vision call used only to drive product search. Separate from
 * generateVisionAnswer (the conversational reply): this asks for a handful of
 * plain search keywords describing the item/style/brand in the image, so
 * getProductsForChat has something real to match against instead of running
 * on an empty query whenever a user uploads a photo with no caption.
 */
export async function detectImageSearchTerms(
  imageDataUrl: string,
  locale: "en" | "ar" = "en",
): Promise<string> {
  const prompt =
    locale === "ar"
      ? "بكلمات قليلة فقط (بدون شرح)، ما نوع المنتج أو الأسلوب أو الفئة الظاهر في هذه الصورة؟ مثال: فستان سهرة أسود، ساعة رجالية فضية، عباية مطرزة."
      : "In a few plain keywords only (no explanation), what type of product, style, or category is shown in this image? Example: black evening dress, silver men's watch, embroidered abaya.";

  const messages = [
    {
      role: "user" as const,
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: imageDataUrl } },
      ],
    },
  ];

  try {
    const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY!.trim(),
      timeout: 20_000,
      maxRetries: 0,
    });
    const response = await client.chat.completions.create({
      model: CHAT_MODEL,
      messages: messages as never,
      reasoning_effort: CHAT_REASONING_EFFORT,
      max_completion_tokens: 40,
    } as never);
    const text = (response as { choices: { message: { content: string } }[] }).choices[0]?.message?.content ?? "";
    return text.trim();
  } catch (error) {
    console.warn("[rag] image search-term detection failed", error);
    return "";
  }
}

/**
 * Breaks an "I need a full X" request into the individual pieces it implies,
 * e.g. "wedding outfit" -> ["abaya", "handbag", "shoes"], "trip to London" ->
 * ["flight", "hotel", "esim"]. Used to auto-assemble a bundle across
 * unrelated partner stores when no Bundle_ID already links the items —
 * without this, "full outfit" style requests could only ever surface items
 * someone had manually pre-linked in the Sheet.
 */
export async function identifyBundleComponents(
  query: string,
  locale: "en" | "ar" = "en",
): Promise<string[]> {
  // Always ask for the pieces in English, even for an Arabic request: these
  // terms are only used internally to search the product catalog, whose
  // subcategory/tags data is English-only, and never shown to the user.
  const prompt =
    locale === "ar"
      ? `المستخدم يطلب طقماً أو مجموعة كاملة (بالعربية): "${query}"\nاذكر 2 إلى 4 قطع أو عناصر تتكوّن منها هذه المجموعة عادةً. اكتب كل عنصر بالإنجليزية فقط (بكلمتين كحد أقصى لكل عنصر)، لأن هذه الكلمات تُستخدم للبحث في قاعدة بيانات إنجليزية ولن تظهر للمستخدم. أجب بقائمة إنجليزية مفصولة بفواصل فقط، بدون شرح. مثال: abaya, handbag, shoes`
      : `The user is asking for a full set or bundle: "${query}"\nList 2 to 4 individual pieces this set would typically include, each in 1-2 words. Reply as a comma-separated list only, no explanation. Example: abaya, handbag, shoes`;

  try {
    const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY!.trim(),
      timeout: 15_000,
      maxRetries: 0,
    });
    const response = await client.chat.completions.create({
      model: CHAT_MODEL,
      messages: [{ role: "user", content: prompt }] as never,
      reasoning_effort: CHAT_REASONING_EFFORT,
      max_completion_tokens: 40,
    } as never);
    const text = (response as { choices: { message: { content: string } }[] }).choices[0]?.message?.content ?? "";
    return text
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .slice(0, 4);
  } catch (error) {
    console.warn("[rag] bundle component detection failed", error);
    return [];
  }
}

export function isOpenAIConfigured(): boolean {
  const key = process.env.OPENAI_API_KEY?.trim();
  return Boolean(key && !key.includes("REPLACE_WITH"));
}
