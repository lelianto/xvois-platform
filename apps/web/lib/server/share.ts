import { createHash } from "node:crypto";
import type { Metadata } from "next";
import { headers } from "next/headers";
import type { PublicAgent } from "@/components/sites/agent-view";
import { HOME_COPY } from "@/lib/plain-language";
import { plainText } from "@/lib/sites-client";
import { formatDate } from "@/lib/utils";
import { logError } from "./log";
import { findAgent } from "./public-agent";
import type { ShareAnswer, ShareCard } from "./share-picture";

/** What a link to a page of this site looks like in a chat, a mail or a post. */

export type PictureKind = "png" | "gif";
const SHARE_SIZES = { png: { width: 1200, height: 630 }, gif: { width: 800, height: 420 } } as const;

/** Slack and Discord play a moving picture. Others show its first frame or spoil it, so they get the still one. */
export const pictureKindFor = (userAgent: string | null): PictureKind =>
  /\b(?:Slackbot|Discordbot)\b/i.test(userAgent ?? "") ? "gif" : "png";

/** `headers` fails outside of a request, where nobody reads the picture. */
const kindOfRequest = async (): Promise<PictureKind> => pictureKindFor((await headers()).get("user-agent"));

interface Shared extends Metadata {
  title: string;
  description: string;
  /** For a link, where the name of the site stands next to it. The title of the page when left out. */
  shareTitle?: string;
  /** The one address of this page. Left out where the address holds a choice or a secret, so that a link keeps all of it. */
  path?: string;
}

async function describe(shared: Shared, card: ShareCard, picture: (kind: PictureKind) => string): Promise<Metadata> {
  const { shareTitle, path, ...metadata } = shared;
  const { description } = metadata;
  const title = shareTitle ?? metadata.title;
  const kind = await kindOfRequest();
  const address = picture(kind);
  const [first] = card.answers;
  const answered = [first?.answer, first?.note].filter(Boolean).join(", ");
  const image = {
    // Chats keep a picture by its address, so other words need another address.
    url: `${address}${address.includes("?") ? "&" : "?"}v=${versionOf(card)}`,
    ...SHARE_SIZES[kind],
    type: `image/${kind}`,
    alt: `${[card.name, card.detail].filter(Boolean).join(", ")}. ${first?.question} ${answered}`,
  };
  return {
    ...metadata,
    ...(path ? { alternates: { canonical: path } } : {}),
    openGraph: { siteName: "XVOIS", type: "website", title, description, ...(path ? { url: path } : {}), images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [{ url: image.url, alt: image.alt }] },
  };
}

/** Raise it when the drawing changes, so chats fetch the pictures again. */
const DRAWING = 1;
const versionOf = (card: ShareCard) =>
  createHash("sha256")
    .update(JSON.stringify([DRAWING, card]))
    .digest("hex")
    .slice(0, 12);

/** The pictures of the pages that are not about one agent. Nothing here comes from a visitor or from an account. */
const PAGES = {
  home: {
    name: HOME_COPY.promise,
    question: "Who sells what I need?",
    answer: "Compare seller-approved prices",
    note: "Check the seller’s signed quote",
  },
  deals: {
    name: "Turn price requests into deals",
    question: "Can we pay less for a whole year?",
    answer: "A signed deal",
    note: "From prices that the seller approved",
  },
  search: {
    name: "Find a seller",
    question: "Who sells what I need?",
    answer: "See who answers",
    note: "Sellers with an agent, and public prices of other websites",
  },
  "quote-desk": {
    name: "Get a signed quote",
    question: "Is this really the price?",
    answer: "Check it yourself",
    note: "Your browser checks the signature of the seller",
  },
  developers: {
    name: "Buyer Agent API reference",
    question: "How does my agent ask for a price?",
    answer: "Over MCP or A2A",
    note: "Open protocols, without an account or a key",
  },
  ucp: {
    name: "Connect a seller checkout with UCP",
    question: "How does a buyer go from quote to checkout?",
    answer: "Open your checkout from Vois",
    note: "Publish your profile and validate the order flow",
  },
  "seller-setup": {
    name: "Full seller setup",
    question: "How do buyers find and check a seller?",
    answer: "Publish your agent and quote key",
    note: "Verify your domain and connect your checkout",
  },
  "buyer-setup": {
    name: "Full buyer setup",
    question: "How do I connect my Buyer Agent?",
    answer: "Find sellers and request quotes",
    note: "Review and approve checkout before paying",
  },
  "new-site": {
    name: "Make an agent from your website",
    question: "What would my agent say?",
    answer: "See it first",
    note: "Enter your website. You need no account to look",
  },
  "sign-in": { name: "Sign in", question: "Where is my agent?", answer: "Sign in", note: "With Google, an email code or a passkey" },
  "your-agents": {
    name: "Your Seller Agents",
    question: "How is my agent doing?",
    answer: "Sign in to see",
    note: "Only its owner can open this page",
  },
  account: { name: "Account", question: "Who may act for me?", answer: "You decide", note: "Sign in to open your own account" },
  connect: {
    name: "Connect an assistant",
    question: "What may my assistant do?",
    answer: "You decide",
    note: "Sign in to answer the request",
  },
  deal: {
    name: "A price for you",
    question: "What would it cost us?",
    answer: "Open your price",
    note: "Share this link only with people who may see it",
  },
  checkout: { name: "Checkout status", question: "Has the seller confirmed it?", answer: "See the status", note: "XVOIS takes no payment" },
  directory: {
    name: "Seller directory",
    question: "Which sellers have an agent?",
    answer: "Browse seller agents",
    note: "Published by the seller",
  },
  compare: {
    name: "Compare offers",
    question: "Which one costs less for us?",
    answer: "Compare them",
    note: "Email sending, by quantity and terms",
  },
  privacy: {
    name: "Privacy",
    question: "What do you keep about me?",
    answer: "Read it in plain words",
    note: "What, why and for how long",
  },
  "demo-deal": {
    name: "Try a deal, from both sides",
    question: "Can we pay less for 50 users?",
    answer: "Yes, for a commitment",
    note: "An example. Nothing is for sale",
  },
  tools: {
    name: "XVOIS on this computer",
    question: "What may an agent do here?",
    answer: "You decide",
    note: "These tools run on your own computer only",
  },
} as const satisfies Record<string, { name: string } & ShareAnswer>;
export type SharedPage = keyof typeof PAGES;

const pageCard = (page: SharedPage): ShareCard => {
  const { name, ...answer } = PAGES[page];
  return { name, answers: [answer] };
};

/** The metadata of a page, with its own title, words and picture for links. */
export const sharePage = (page: SharedPage, shared: Shared): Promise<Metadata> =>
  describe(shared, pageCard(page), (kind) => `/preview/${page}.${kind}`);

export const shareHome = (shared: Shared) => sharePage("home", shared);

const LETTERS = /^[\u0020-\u007e\u00a0-\u024f\u1e00-\u1eff\u2013\u2014\u2018-\u201e\u2026\u20ac]+$/;
/** The text, when the fonts of the picture have all its letters. */
function drawable(text: string, longest = 200): string | undefined {
  const line = plainText(text).replace(/\s+/g, " ").trim();
  if (!LETTERS.test(line)) return undefined;
  return line.length <= longest ? line : `${line.slice(0, longest).replace(/\s+\S*$/, "")}…`;
}

const PRICE = /^(.*?)( per (?:night|hour|person|month))?(?: \((.*)\))?$/s;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The question of the page and the answer of the agent. A cost that stays open is always named. */
function answerOf({ title, price }: PublicAgent["offers"][number]): ShareAnswer {
  const [, amount = "", unit = "", costs] = PRICE.exec(price) ?? [];
  const thing = drawable(title, 48);
  const note = [unit.trim(), costs && (drawable(costs) ?? "other costs may be added")].filter(Boolean).join(", ");
  return { question: thing ? `How much is ${thing}?` : "What does it cost?", answer: capital(amount), ...(note ? { note } : {}) };
}

export function agentCard(agent: PublicAgent, offerId?: string, now = new Date()): ShareCard {
  const name = drawable(agent.name, 70);
  const rank = ({ id, price }: PublicAgent["offers"][number]) => (id === offerId ? 0 : /\d/.test(price) ? 1 : 2);
  const answers = [...agent.offers]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 3)
    .map(answerOf);
  const pages = agent.pages.length;
  return {
    name: name ?? agent.domain,
    ...(name && name !== agent.domain ? { detail: agent.domain } : {}),
    // A chat keeps the picture for a long time, so it says when these prices were valid.
    date: formatDate(now.toISOString()),
    answers:
      answers.length > 0
        ? answers
        : [
            {
              question: "What do you offer?",
              answer: "Ask the agent",
              note:
                pages > 0
                  ? `It answers from ${pages} ${pages === 1 ? "page" : "pages"} that the owner approved`
                  : "It answers from what the owner approved",
            },
          ],
  };
}

const MAX_SUMMARY = 200;
/** Whole prices only, with everything that may be added to them. */
export function agentSummary({ domain, offers }: PublicAgent): string {
  const end = `Approved by the owner of ${domain}.`;
  let text = "";
  for (const { title, price } of offers) {
    const next = `${text}${plainText(title).replace(/\s+/g, " ").trim()}: ${plainText(price)}. `;
    if (next.length + end.length > MAX_SUMMARY) break;
    text = next;
  }
  return text
    ? text + end
    : `Ask the agent of ${domain} about prices and services. It answers from what the owner approved and names its sources.`;
}

export function shareAgent(agent: PublicAgent, shared: Shared, offerId?: string): Promise<Metadata> {
  const known = agent.offers.some(({ id }) => id === offerId) ? offerId : undefined;
  const query = known ? `?${new URLSearchParams({ offer: known })}` : "";
  return describe(shared, agentCard(agent, known), (kind) => `/agents/${encodeURIComponent(agent.domain)}/preview.${kind}${query}`);
}

const MAX_KEPT = 40;
const kept = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
/** Drawing takes a lot of work, so each kind draws one picture at a time. */
const last: Record<PictureKind, Promise<unknown>> = { png: Promise.resolve(), gif: Promise.resolve() };

function pictureOf(card: ShareCard, kind: PictureKind): Promise<Uint8Array<ArrayBuffer>> {
  // By what is drawn and not by the address, so nobody can ask for more work with other addresses.
  const key = `${kind} ${versionOf(card)}`;
  const known = kept.get(key);
  if (known) return known;
  const picture = last[kind].then(async () => {
    const { drawMotion, drawStill } = await import("./share-picture");
    return kind === "gif" ? drawMotion(card) : drawStill(card);
  });
  last[kind] = picture.catch(() => undefined);
  kept.set(key, picture);
  picture.catch(() => kept.delete(key));
  const oldest = kept.keys().next().value;
  if (kept.size > MAX_KEPT && oldest !== undefined) kept.delete(oldest);
  return picture;
}

async function respond(kind: PictureKind, find: () => Promise<ShareCard | undefined>): Promise<Response> {
  try {
    const card = await find();
    if (!card) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    return new Response(await pictureOf(card, kind), {
      headers: { "Content-Type": `image/${kind}`, "Cache-Control": "public, max-age=3600" },
    });
  } catch (error) {
    logError("a picture for links could not be drawn", error);
    return new Response(null, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export const agentPicture = (request: Request, domain: string, kind: PictureKind): Promise<Response> =>
  respond(kind, async () => {
    const agent = await findAgent(domain);
    return agent && agentCard(agent, new URL(request.url).searchParams.get("offer") ?? undefined);
  });

export function pagePicture(file: string): Promise<Response> {
  const [, page = "", kind] = /^([a-z-]+)\.(png|gif)$/.exec(file) ?? [];
  return respond(kind === "gif" ? "gif" : "png", async () => (Object.hasOwn(PAGES, page) ? pageCard(page as SharedPage) : undefined));
}
