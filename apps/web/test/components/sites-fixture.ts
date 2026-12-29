import type { OfferItem, PageItem, Preview, SiteDetails } from "@xvois/onboarding/contract";
import { vi } from "vitest";

export const DOMAIN = "harbor-hotel.example";
const SITE = `https://${DOMAIN}`;

export const page = (change: Partial<PageItem> = {}): PageItem => ({
  url: `${SITE}/`,
  title: "Harbor Hotel",
  excerpt: "Guests can cancel free of charge.",
  fingerprint: "page-1",
  approved: false,
  ...change,
});

export const offer = (change: Partial<OfferItem> = {}): OfferItem => ({
  id: "sea",
  title: "Sea room",
  price: "USD 80.00 per night",
  tax: "unknown",
  sourceUrl: `${SITE}/rooms`,
  quote: "Sea room from only $80 a night",
  fingerprint: "offer-1",
  approvable: true,
  approved: false,
  ...change,
});

export const preview = (change: Partial<Preview> = {}): Preview => ({
  id: "p1",
  domain: DOMAIN,
  host: DOMAIN,
  name: "Harbor Hotel",
  pages: [page()],
  offers: [offer()],
  skipped: [{ url: `${SITE}/menu.pdf`, reason: "This is a PDF, not a page." }],
  expiresAt: "2026-12-25T08:00:00.000Z",
  ...change,
});

export const site = (change: Partial<SiteDetails> = {}): SiteDetails => ({
  domain: DOMAIN,
  host: DOMAIN,
  name: "Harbor Hotel",
  state: "draft",
  updatedAt: "2026-12-24T08:00:00.000Z",
  readAt: "2026-12-24T08:00:00.000Z",
  automaticUpdates: true,
  claim: {
    domain: DOMAIN,
    host: DOMAIN,
    status: "pending",
    expiresAt: "2026-12-31T08:00:00.000Z",
    dns: { type: "TXT", name: `_xvois-challenge.${DOMAIN}`, shortName: "_xvois-challenge", value: "xvois-verification=abc" },
    file: { url: `${SITE}/.well-known/xvois-domain-verification.txt`, content: "xvois-domain-verification=abc" },
    tag: { page: `${SITE}/`, line: '<meta name="xvois-domain-verification" content="abc">' },
  },
  ownership: { status: "verified", method: "dns-txt", verifiedAt: "2026-12-24T08:00:00.000Z" },
  pages: [page(), page({ url: `${SITE}/rooms`, title: "Rooms", excerpt: "Twelve rooms by the sea.", fingerprint: "page-2" })],
  offers: [offer()],
  statements: [],
  toCheck: { prices: 0, pages: 0 },
  links: {
    page: `https://xvois.com/agents/${DOMAIN}`,
    a2a: `https://xvois.com/agents/${DOMAIN}/a2a`,
    card: `https://xvois.com/agents/${DOMAIN}/agent-card.json`,
    keys: `https://xvois.com/agents/${DOMAIN}/keys.json`,
  },
  ...change,
});

export const unproven = (change: Partial<SiteDetails> = {}) => site({ state: "unverified", ownership: undefined, ...change });

export const refusal = (status: number, code: string, message = "Refused.", problem?: string) =>
  Response.json({ error: { code, message, ...(problem ? { problem } : {}) } }, { status });

type Reply = object | Response | Promise<object | Response>;

/** Plays the API. A list answers one call after another, and its last entry stays. A call without an entry fails the test. */
export function fakeApi(routes: Record<string, Reply | Reply[]>) {
  const calls: Array<{ route: string; body: unknown; init: RequestInit }> = [];
  const waiting = new Map(Object.entries(routes).map(([route, reply]) => [route, Array.isArray(reply) ? [...reply] : [reply]]));
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    const route = `${init.method ?? "GET"} ${path}`;
    calls.push({ route, body: init.body ? JSON.parse(String(init.body)) : undefined, init });
    const replies = waiting.get(route);
    if (!replies) throw new Error(`Unexpected call: ${route}`);
    const reply = await (replies.length > 1 ? replies.shift() : replies[0]);
    if (init.signal?.aborted) throw new DOMException("Stopped", "AbortError");
    return reply instanceof Response ? reply.clone() : Response.json(reply);
  });
  return { calls, sent: (route: string) => calls.filter((call) => call.route === route).map((call) => call.body) };
}
