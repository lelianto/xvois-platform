import { currencyExponent, type Money, type Offer } from "@xvois/compiler";
import { verifyOfferApproval, verifyPageApproval, type SitePage } from "@xvois/trust";
import type { LoadedBundle } from "./bundle.js";
import { findPlanFit, type PlanFit, statedAmounts } from "./plan-fit.js";
import { tokenize, words } from "./words.js";

export interface AnswerPage extends SitePage {
  /** Typed by the owner as a fact, so even three words are an answer. On a website they are mostly a button. */
  stated?: boolean;
}

/** What an agent may say in the owner's name right now. */
export interface ApprovedContent {
  offers: Offer[];
  pages: AnswerPage[];
}

/** Keeps only offers and pages whose approval matches the exact content, the domain and the date. */
export function approvedContent(bundle: LoadedBundle, options: { siteUrl: string; now: string }): ApprovedContent {
  const nowMs = Date.parse(options.now);
  const offerApprovals = new Map(bundle.offerApprovals.map((item) => [item.offerId, item.approval]));
  const pageApprovals = new Map(bundle.pageApprovals.map((item) => [item.url, item.approval]));
  return {
    offers: bundle.offers.filter(
      (offer) =>
        offer.status !== "disabled" &&
        Date.parse(offer.validUntil) > nowMs &&
        verifyOfferApproval(offer, offerApprovals.get(offer.id), options).valid,
    ),
    pages: bundle.pages.filter((page) => verifyPageApproval(page, pageApprovals.get(page.url), options).valid),
  };
}

export interface SiteAnswer {
  /** False when nothing the owner approved clearly answers the question. The text may then quote what comes closest. */
  answered: boolean;
  text: string;
  /** Addresses of the quoted pages and prices. */
  sources: string[];
  offerIds: string[];
}

/** Picks which numbered excerpts answer a question. It returns numbers only, so it cannot add words of its own. */
export type ExcerptSelector = (input: { question: string; excerpts: string[] }) => Promise<{ answered: boolean; picks: number[] }>;

const PRICE_WORDS = words("price prices pricing cost costs fee fees rate rates much harga harganya biaya biayanya tarif berapa");
/** Asks for prices when nothing else is asked: "which plans do you have?". Next to another word these words are only its frame. */
const PLAN_WORDS = words("plan plans package packages month monthly year paket bulan bulanan per sebulan");
/** The same, but next to another word they matter: cancelling a subscription is not cancelling an order. */
const SUBSCRIPTION_WORDS = words("subscription subscriptions langganan berlangganan");
const isIndonesian = (question: string) =>
  /\b(apa|apakah|berapa|bagaimana|gimana|harga|biaya|bisa|yang|untuk|saya|dengan|kalau|ada|cara|kapan|siapa)\b/i.test(question);

function moneyText({ amount, currency }: Money): string {
  const digits = currencyExponent(currency);
  const value = (amount / 10 ** digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  return `${currency} ${value}`;
}

const UNIT = { once: "", per_night: " per night", per_hour: " per hour", per_person: " per person", per_month: " per month" };

/** One price in words. Costs that the site leaves open are named, never left out. */
export function describeOffer({ title, price }: Pick<Offer, "title" | "price">): string {
  const { amount, minAmount, maxAmount } = price;
  let value = "price on request";
  if (amount) value = moneyText(amount);
  else if (minAmount && maxAmount) value = `${moneyText(minAmount)} to ${moneyText(maxAmount)}`;
  else if (minAmount) value = `from ${moneyText(minAmount)}`;
  const notes: string[] = [];
  if (price.tax.treatment === "excluded") notes.push(`tax${price.tax.ratePercent ? ` of ${price.tax.ratePercent}%` : ""} is added`);
  if (price.tax.treatment === "unknown") notes.push("the site does not say whether tax is included");
  for (const fee of price.fees) if (fee.paidBy !== "seller") notes.push(`${fee.label.toLowerCase()} may be added`);
  return `${title}: ${value}${UNIT[price.billingUnit]}${notes.length > 0 ? ` (${notes.join("; ")})` : ""}`;
}

interface Passage {
  url: string;
  /** The heading above the text, for example the name of a plan. */
  heading: string;
  text: string;
  tokens: Set<string>;
  /** False for the words of a button or a label, such as "Create a free account". They match a question but tell nothing. */
  tells: boolean;
}

const PASSAGE_LENGTH = 280;
const HEADING = /^#(?: |$)/;
const ADDRESS = /[^\s@]@[^\s@]+\.\p{L}{2}/u;
/** Without the questions in it, because a question is not an answer. */
const tells = (text: string) => {
  const rest = text.replace(/[^.!?]*\?/g, "").trim();
  return /\d|[.!:](?:\s|$)/.test(rest) || ADDRESS.test(rest) || rest.split(/\s+/).length >= 8;
};

/** Cuts pages into quotable pieces. Short lines are joined, but never across a heading. */
function passagesOf(pages: AnswerPage[]): Passage[] {
  const passages: Passage[] = [];
  for (const page of pages) {
    let heading = "";
    let current = "";
    const flush = () => {
      if (current) {
        const tokens = new Set(tokenize(`${heading} ${current}`));
        if (ADDRESS.test(current)) tokens.add("contact");
        passages.push({ url: page.url, heading, text: current, tokens, tells: page.stated === true || tells(current) });
      }
      current = "";
    };
    for (const line of page.text.split("\n")) {
      if (HEADING.test(line)) {
        flush();
        heading = line.replace(HEADING, "").slice(0, 200);
        continue;
      }
      for (const sentence of line.split(/(?<=[.!?])\s+/)) {
        const piece = sentence.slice(0, 600);
        if (current && current.length + piece.length > PASSAGE_LENGTH) flush();
        current = current ? `${current} ${piece}` : piece;
        // A question stays together with what follows, which is its answer.
        if (current.length > 90 && !current.endsWith("?")) flush();
      }
    }
    flush();
  }
  return passages;
}

const labelled = ({ heading, text }: Passage) => (heading ? `${heading}: "${text}"` : `"${text}"`);

const MAX_OFFERS = 10;
const MAX_PASSAGES = 3;
/** Share of the question, by weight of its words, that a passage must cover before it counts as an answer. */
const MIN_COVERAGE = 0.7;
/** In a question with this many words or fewer, each of them matters. */
const SHORT_QUESTION = 3;
/** Share of the words of two questions that both have, before they count as one question. */
const SAME_QUESTION = 0.6;
/** Below that and above this, a passage is shown as the closest text and not as an answer. */
const CLOSE_COVERAGE = 0.25;

/** "Do you support SMTP?" asks about SMTP. The verb is not a subject, and a page about the support team is no answer. */
const YOU_HAVE = /\b(do|does|can|will) (you|it|they) (?:also )?(?:support|offer|provide|have|sell)\b/i;
const YOU_HAVE_ID = /\b(apa|apakah|kalian|anda|kamu|bisa)\b(.*?)\b(?:mendukung|menyediakan|menawarkan|menjual)\b/i;
/** "Does it work with Slack?" asks about Slack. */
const WORKS_WITH = /\bworks? with\b/i;
/** Asked together with something else, a year is a condition. "Every month" does not answer it. */
const YEAR = /\b(?:years?|yearly|annual|annually|setahun|tahun|tahunan)\b/i;
const ASKS_NUMBER = /\b(?:how (?:many|often|long)|berapa)\b/i;
const HOLDS_NUMBER =
  /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|every|daily|hourly|weekly|unlimited|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh|setiap|tiap|harian|sekali)\b/i;

/** Text sent to a selector for one question, in characters. This bounds what a question can cost. */
const MAX_EXCERPT_TEXT = 24_000;

interface Search {
  answer: SiteAnswer;
  /** The words of the question name the prices it asks for, so nothing is left to interpret. */
  settled: boolean;
  /** Every passage, with the best word matches first. */
  ranked: Passage[];
}

function sentences(question: string, seller: string) {
  const say = (english: string, bahasa: string) => (isIndonesian(question) ? bahasa : english);
  return {
    prices: say(`Prices of ${seller}:`, `Harga ${seller}:`),
    fits: say(`A price of ${seller} that covers this amount:`, `Harga ${seller} yang mencakup jumlah ini:`),
    tooSmall: say(
      `${seller} has no approved price that states an amount this large. The largest is:`,
      `${seller} tidak punya harga yang menyebut jumlah sebesar ini. Yang terbesar:`,
    ),
    once: say("paid once, not every month", "dibayar sekali, bukan tiap bulan"),
    says: say(`${seller} says on its website:`, `Di websitenya, ${seller} menulis:`),
    noSuchPrice: say(
      `${seller} has no approved price that matches this. The approved prices are:`,
      `${seller} tidak punya harga yang cocok dengan pertanyaan ini. Harga yang disetujui:`,
    ),
    closestPrice: say(
      `${seller} has no approved text that answers all of this. The closest price:`,
      `${seller} tidak punya teks yang menjawab semuanya. Harga yang paling dekat:`,
    ),
    closest: say(
      `${seller} has no approved text that clearly answers this. The closest text on its website:`,
      `${seller} tidak punya teks yang jelas menjawab ini. Teks yang paling dekat di websitenya:`,
    ),
    nothing: say(
      `${seller} has not approved any information that answers this.`,
      `${seller} belum menyetujui informasi yang menjawab pertanyaan ini.`,
    ),
  };
}

/** Every answer is built here, from approved offers and passages only. */
function compose(intro: string, answered: boolean, content: { offers?: Offer[]; passages?: Passage[] }): SiteAnswer {
  const { offers = [], passages = [] } = content;
  return {
    answered,
    text: [
      intro,
      ...offers.map((offer) => `- ${describeOffer(offer)}`),
      ...passages.map((passage) => `- ${labelled(passage)} (${passage.url})`),
    ].join("\n"),
    sources: [...new Set([...offers.map((offer) => offer.source.url), ...passages.map((passage) => passage.url)])],
    offerIds: offers.map((offer) => offer.id),
  };
}

/** The price with the words of the seller that state the amount, on one line. */
function composeFit(intro: string, answered: boolean, { offer, quote, paidOnce }: PlanFit, once: string): SiteAnswer {
  const answer = compose(intro, answered, { offers: [offer] });
  return { ...answer, text: `${answer.text}, "${quote}"${paidOnce ? `, ${once}` : ""}` };
}

function searchWords(question: string, content: ApprovedContent, sellerName: string): Search {
  const text = sentences(question, sellerName);
  const offers = content.offers.slice(0, MAX_OFFERS);
  const known = new Set(tokenize(sellerName));
  const asked = question
    .replace(/\bwho(?:'s| is| are)? behind\b/i, "founder")
    .replace(YOU_HAVE, "$1 $2")
    .replace(YOU_HAVE_ID, "$1$2")
    .replace(WORKS_WITH, "with")
    .replace(/\bhow long\b/i, "how");
  const raw = [...new Set(tokenize(asked))].filter((word) => !known.has(word));
  const spoken = question.toLowerCase().split(/[^\p{L}]+/u);
  const other = raw.filter((word) => !PRICE_WORDS.has(word) && !PLAN_WORDS.has(word));
  const about = other.filter((word) => !SUBSCRIPTION_WORDS.has(word));
  const topics = about.length > 0 ? other : [];
  const asksPrice = spoken.some(
    (word) => PRICE_WORDS.has(word) || (topics.length === 0 && (PLAN_WORDS.has(word) || SUBSCRIPTION_WORDS.has(word))),
  );

  const passages = passagesOf(content.pages);
  const search = topics.length > 0 ? topics : raw;
  const weight = new Map(
    search.map((word) => [word, Math.log(1 + (passages.length + 1) / (1 + passages.filter((item) => item.tokens.has(word)).length))]),
  );
  const namesSeller = ({ tokens }: Passage) => known.size > 0 && [...known].every((word) => tokens.has(word));
  const inHeading = ({ heading }: Passage) => {
    const above = new Set(tokenize(heading));
    return search.filter((word) => above.has(word)).length;
  };
  /** The website asks the same question itself, for example in a FAQ, so what follows is its answer. */
  const asksTheSame = ({ heading, text: quote }: Passage) =>
    [heading, ...quote.split(/(?<=[.!?])\s+/)].some((sentence) => {
      if (!sentence.endsWith("?")) return false;
      const own = new Set(tokenize(sentence).filter((word) => !known.has(word)));
      const shared = search.filter((word) => own.has(word)).length;
      return shared / (own.size + search.length - shared) >= SAME_QUESTION;
    });
  /** Customers who say something nice are often founders too, so the word has to stand next to the name of the seller. */
  const namesFounder = ({ text: quote }: Passage) =>
    /found(?:ers?|ed)[^.]{0,12}\0|\0[^.]{0,12}found|(?:pendiri|mendirikan)[^.]{0,12}\0|\0[^.]{0,12}didirikan/.test(
      quote.toLowerCase().replaceAll(sellerName.toLowerCase(), "\0"),
    );
  /** A plain "no" must not hide behind quotes that only mention the subject. */
  const denies = ({ text: quote }: Passage) =>
    (YOU_HAVE.test(question) || YOU_HAVE_ID.test(question)) &&
    [...quote.matchAll(/\b(?:no|not|without|tidak ada|tidak|bukan|tanpa) ([\p{L}\p{N}]+)/giu)].some(([, next = ""]) =>
      tokenize(next).some((word) => search.includes(word)),
    );
  const total = [...weight.values()].reduce((sum, value) => sum + value, 0);
  /** For passages with the same words. The first difference decides. */
  const rank = (passage: Passage) => [
    Number(asksTheSame(passage)),
    Number(denies(passage)),
    inHeading(passage),
    Number(namesSeller(passage)),
    -passage.text.length,
  ];
  const scored = passages
    .map((passage) => {
      const score =
        total === 0 ? 0 : search.reduce((sum, word) => sum + (passage.tokens.has(word) ? (weight.get(word) ?? 0) : 0), 0) / total;
      return { passage, score, rank: score > 0 ? rank(passage) : [] };
    })
    .sort(
      (a, b) => b.score - a.score || b.rank.map((value, index) => value - (a.rank[index] ?? 0)).find((difference) => difference !== 0) || 0,
    )
    .filter(({ passage }, index, all) => all.findIndex((other) => labelled(other.passage) === labelled(passage)) === index);
  const done = (answer: SiteAnswer, settled = false): Search => ({ answer, settled, ranked: scored.map(({ passage }) => passage) });
  const best = (coverage: number, fits: (passage: Passage) => boolean = () => true) =>
    scored
      .filter(({ passage, score }) => score >= coverage && fits(passage))
      .slice(0, MAX_PASSAGES)
      .map(({ passage }) => passage);
  // A number in the question is a condition. Text about another number answers another question.
  const amounts = search.filter((word) => /^\d+$/.test(word));
  const asksNumber = ASKS_NUMBER.test(question);
  const asksYear = YEAR.test(question);
  // The website never uses such a word, so no quote can be about it.
  const unknown = search.some((word) => !passages.some(({ tokens }) => tokens.has(word)));
  /** "How many websites with Starter?" The price of Starter does not say. */
  const counts = /\b(?:how many|berapa)\b/i.test(question) && !spoken.some((word) => word !== "berapa" && PRICE_WORDS.has(word));
  const answers = best(
    MIN_COVERAGE,
    (passage) =>
      !unknown &&
      (search.length > SHORT_QUESTION || search.every((word) => passage.tokens.has(word))) &&
      (!asksYear || YEAR.test(`${passage.heading} ${passage.text}`)) &&
      passage.tells &&
      (!search.includes("founder") || namesFounder(passage)) &&
      amounts.every((word) => passage.tokens.has(word)) &&
      (!asksNumber || HOLDS_NUMBER.test(passage.text)),
  );

  const fit = findPlanFit(question, content, known);
  if (fit?.complete) return done(composeFit(fit.covers ? text.fits : text.tooSmall, fit.covers, fit, text.once), true);

  const names = (offer: Offer) => {
    const title = new Set(tokenize(offer.title));
    return topics.filter((word) => title.has(word) || (word === "free" && offer.price.amount?.amount === 0));
  };
  const named = content.offers.filter((offer) => names(offer).length > 0).slice(0, MAX_OFFERS);
  if (named.length > 0 && (asksPrice || topics.length === 1)) {
    const covered = new Set(named.flatMap(names));
    const settled = topics.every((word) => covered.has(word));
    if (!settled && answers.length > 0) return done(compose(text.says, true, { offers: named, passages: answers }));
    if (!settled && counts) return done(compose(text.closest, false, { offers: named, passages: best(CLOSE_COVERAGE) }));
    return done(compose(text.prices, true, { offers: named }), settled);
  }
  if (asksPrice && topics.length === 0 && offers.length > 0) return done(compose(text.prices, true, { offers }), true);

  if (answers.length > 0) return done(compose(text.says, true, { passages: answers }));
  // "What is Example Shop?" names nothing but the seller, so the start of its first page answers it.
  if (raw.length === 0 && passages.length > 0) return done(compose(text.says, true, { passages: passages.slice(0, MAX_PASSAGES) }));
  // The amount fits, but the question has another condition that the price does not state.
  if (fit?.covers) return done(composeFit(text.closestPrice, false, fit, text.once));
  if (asksPrice && !counts && offers.length > 0) return done(compose(text.noSuchPrice, false, { offers }));
  const close = best(CLOSE_COVERAGE);
  if (close.length > 0) return done(compose(text.closest, false, { passages: close }));
  return done(compose(text.nothing, false, {}));
}

/**
 * Answers from approved content only, by quoting it. It compares words, not meaning, and needs no model.
 */
export function answerFromSite(question: string, content: ApprovedContent, sellerName: string): SiteAnswer {
  return searchWords(question, content, sellerName).answer;
}

/**
 * The same, but `select` decides which excerpts answer the question. The answer is still made of quotes only.
 * A plain price question never reaches `select`. When `select` fails, its error goes to the caller, who can
 * fall back to `answerFromSite`.
 */
export async function answerWithSelector(
  question: string,
  content: ApprovedContent,
  sellerName: string,
  select: ExcerptSelector,
): Promise<SiteAnswer> {
  const { answer, settled, ranked } = searchWords(question, content, sellerName);
  if (settled) return answer;
  const offers = content.offers.slice(0, MAX_OFFERS);
  const excerpts = offers.map((offer) =>
    [`Price: ${describeOffer(offer)}`, ...statedAmounts(offer, content.pages).map(({ quote }) => quote)].join(", "),
  );
  let room = MAX_EXCERPT_TEXT - excerpts.join("").length;
  const passages: Passage[] = [];
  for (const passage of ranked) {
    const excerpt = labelled(passage);
    room -= excerpt.length;
    if (room < 0) break;
    passages.push(passage);
    excerpts.push(excerpt);
  }
  if (excerpts.length === 0) return answer;

  const { answered, picks } = await select({ question, excerpts });
  const valid = [...new Set(picks)].filter((pick) => Number.isInteger(pick) && pick >= 0 && pick < excerpts.length);
  const pickedOffers = offers.filter((_offer, index) => valid.includes(index));
  const pickedPassages = valid.flatMap((pick) => passages[pick - offers.length] ?? []).slice(0, MAX_PASSAGES);
  const text = sentences(question, sellerName);
  if (pickedOffers.length + pickedPassages.length === 0) return compose(text.nothing, false, {});
  const intro = !answered ? text.closest : pickedPassages.length === 0 ? text.prices : text.says;
  return compose(intro, answered, { offers: pickedOffers, passages: pickedPassages });
}
