import { extractPage, readSalesEmails } from "@xvois/compiler";
import { readBuyLink } from "./buy-links.js";
import type { FoundLink } from "./contract.js";

const MAX_FOUND = 3;
const MAX_LABEL = 60;
/** The text of a button is short. A longer one is a whole card or a sentence, where one word proves nothing. */
const MAX_BUTTON = 40;

const BUY_PART = /^(?:checkout|buy|buy-now|order|order-now|purchase|beli|pesan|pesan-sekarang)$/;
const BUY_TEXT = /^(?:buy|order|checkout|beli|pesan)\b/i;
const SIGN_UP_PART = /^(?:sign[-_]?up(?:[-_].*)?|register|registration|get-?started|trial|free-trial|start-trial|daftar)$/;
const SIGN_UP_TEXT =
  /^(?:get started|sign up|start (?:now|(?:your |a )?free|for free)|start (?:your |a )?trial|try .{0,20}free|try (?:it )?now|create (?:an |your |a free )?account|daftar|mulai|coba gratis|buat akun)\b/i;
const PRICE_PATH = /^\/(?:[a-z-]+\/)?(?:prices?|pricing|plans?|harga|tarif)\/?$/i;
const MARKETPLACE = /(?:^|\.)(?:tokopedia\.com|shopee\.[a-z.]+|lazada\.[a-z.]+|blibli\.com|bukalapak\.com)$/;
/** Places where the same words mean something else. */
const OTHER_PART =
  /^(?:log-?in|sign-?in|docs?|documentation|blog|news|help|support|guides?|learn|academy|careers?|jobs|partners?|resellers?|vendors?|freelancers?|mitra|affiliates?|referral|newsletter|webinars?|events?|community|quickstart|templates?(?:-.*)?|settings|billing)$/;
/** The mailbox of a small shop is often a general one. Others, such as privacy@ or jobs@, are not for buyers. */
const SALES_MAILBOX =
  /^(?:sales|orders?|buy|shop|store|booking|reservations?|penjualan|pemesanan|pesan|order-?online|hello|hi|halo|info|contact|kontak)$/i;
const PHONE = /^\+?[\d\s().-]+$/;
const TRACKING = /^(?:utm_.*|ref|gclid|fbclid)$/i;
/** Such an address is for one plan or one campaign, so it does not fit every price. */
const ONE_PLAN = /plan|tier|product|price|offer|discount|coupon|promo/i;

/** Lower comes first. The seller's own website goes before others, because a link away from it needs a look. */
const RANK = { buy: 0, signUp: 1, whatsapp: 2, buyElsewhere: 3, signUpElsewhere: 4, prices: 5, email: 6, onePlan: 7 };

interface Candidate extends FoundLink {
  rank: number;
  /** Only the words of the link say what it is, not its address. */
  wordsOnly: boolean;
  /** It carries choices, such as a language. */
  narrow: boolean;
  uses: number;
}

const isWhatsApp = ({ hostname }: URL) => hostname === "wa.me" || /(?:^|\.)whatsapp\.com$/.test(hostname);

/** Only a whole number counts. The digits in `wa.me/message/CODE` are part of a code, not a number. */
function whatsAppNumber(url: URL): string | undefined {
  const text = url.hostname === "wa.me" ? decodeURIComponent(url.pathname).replace(/^\/|\/$/g, "") : url.searchParams.get("phone")?.trim();
  return text && PHONE.test(text) ? text.replace(/\D/g, "") : undefined;
}

const isElsewhere = (host: string, domain: string) => host !== domain && !host.endsWith(`.${domain}`);

function rankOf(url: URL, text: string, elsewhere: boolean): Pick<Candidate, "rank" | "wordsOnly"> | undefined {
  const parts = url.pathname.toLowerCase().split("/").filter(Boolean);
  const names = [...parts, url.hostname.split(".")[0] ?? ""];
  if (names.some((name) => OTHER_PART.test(name))) return undefined;
  const says = (pattern: RegExp) => text.length <= MAX_BUTTON && pattern.test(text);
  const buy = names.some((name) => BUY_PART.test(name)) || (elsewhere && MARKETPLACE.test(url.hostname));
  if (buy || says(BUY_TEXT)) return { rank: elsewhere ? RANK.buyElsewhere : RANK.buy, wordsOnly: !buy };
  const signUp = names.some((name) => SIGN_UP_PART.test(name));
  if (signUp) return { rank: elsewhere ? RANK.signUpElsewhere : RANK.signUp, wordsOnly: false };
  // Before the words, because "Get started" often leads to the prices.
  if (!elsewhere && PRICE_PATH.test(url.pathname)) return { rank: RANK.prices, wordsOnly: false };
  return says(SIGN_UP_TEXT) ? { rank: elsewhere ? RANK.signUpElsewhere : RANK.signUp, wordsOnly: true } : undefined;
}

function readLink(
  { href, text: label, forSales }: { href: string; text: string; forSales?: true },
  pageUrl: string,
  domain: string,
): Omit<Candidate, "uses"> | undefined {
  const url = new URL(href, pageUrl);
  const found = { label: label.slice(0, MAX_LABEL), sourceUrl: pageUrl, wordsOnly: false, narrow: false };
  if (url.protocol === "mailto:") {
    const to = readBuyLink(`mailto:${url.pathname}`);
    const [mailbox = "", host = ""] = to.slice("mailto:".length).split("@");
    if (!forSales && !SALES_MAILBOX.test(mailbox)) return undefined;
    return { ...found, to, rank: RANK.email, ...(isElsewhere(host, domain) ? { elsewhere: true } : {}) };
  }
  if (isWhatsApp(url)) {
    const number = whatsAppNumber(url);
    return number ? { ...found, to: readBuyLink(`+${number}`), rank: RANK.whatsapp } : undefined;
  }

  const elsewhere = isElsewhere(url.hostname, domain);
  if (!elsewhere && url.pathname === "/" && url.hostname === new URL(pageUrl).hostname) return undefined;
  const kind = rankOf(url, label, elsewhere);
  if (!kind) return undefined;
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  const onePlan = [...url.searchParams.keys()].some((name) => ONE_PLAN.test(name));
  return {
    ...found,
    ...kind,
    ...(onePlan ? { rank: RANK.onePlan } : {}),
    to: readBuyLink(url.href),
    narrow: url.search !== "",
    ...(elsewhere ? { elsewhere: true } : {}),
  };
}

/**
 * Finds where a website already sends its buyers, best first. These are only proposals: the texts come from the website, and
 * nothing here reaches a buyer before the owner approves it. Every address passes the same check as one that is typed.
 */
export function findBuyLinks(pages: ReadonlyArray<{ url: string; html: string }>, domain: string): FoundLink[] {
  const candidates = new Map<string, Candidate>();
  for (const page of pages) {
    const emails = readSalesEmails(page.html).map((email) => ({
      href: `mailto:${email.replace(/^mailto:/i, "")}`,
      text: "",
      forSales: true as const,
    }));
    for (const found of [...extractPage(page.html, page.url).links, ...emails]) {
      let link: ReturnType<typeof readLink>;
      try {
        link = readLink(found, page.url, domain);
      } catch {
        // An address that an owner may not type is not proposed either.
        continue;
      }
      if (!link) continue;
      const key = link.to.replace(/\/$/, "");
      const known = candidates.get(key);
      if (!known) candidates.set(key, { ...link, uses: 1 });
      else {
        known.uses += 1;
        known.rank = Math.min(known.rank, link.rank);
        known.label ||= link.label;
      }
    }
  }
  return [...candidates.values()]
    .sort((a, b) => a.rank - b.rank || Number(a.wordsOnly) - Number(b.wordsOnly) || Number(a.narrow) - Number(b.narrow) || b.uses - a.uses)
    .slice(0, MAX_FOUND)
    .map(({ to, label, sourceUrl, elsewhere }) => ({ to, label, sourceUrl, ...(elsewhere ? { elsewhere } : {}) }));
}
