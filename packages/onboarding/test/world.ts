import { createAuditLog, type AgentActor, type HumanActor, type Mail } from "@xvois/identity";
import { MemoryStore, type Store } from "@xvois/store";
import { SiteClaims } from "@xvois/trust";
import type { ApprovalInput, OwnerStatement, SiteDetails } from "../src/contract.js";
import { createSites, type SitesOptions } from "../src/sites.js";
import { createWebsiteReader, type WebsiteReaderOptions } from "../src/website-reader.js";

export const START = Date.parse("2026-12-24T08:00:00.000Z");
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const SHOP = "shop.example";

export const page = (title: string, body: string) => `<html><head><title>${title}</title></head><body>${body}</body></html>`;
export const product = (name: string, price: string, extra = "") =>
  `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"${name}","description":"${name}",
  "offers":{"@type":"Offer","price":"${price}","priceCurrency":"USD"${extra}}}</script>`;

type Answer = string | { status?: number; location?: string; type?: string; body?: string };

export const SHOP_PAGES: Record<string, Answer> = {
  "https://shop.example/": page(
    "Harbor Shop | Lamps by the sea",
    `${product("Sea lamp", "80.00")}<h1>Harbor Shop</h1><p>Sea lamp for 80.00 dollars.</p><a href="/returns">Returns</a>`,
  ),
  "https://shop.example/returns": page("Returns", "<h1>Returns</h1><p>Customers can return a lamp within thirty days.</p>"),
};

/** A small internet with one store. Tests change the websites, the DNS and the clock. */
export function world(change: Partial<SitesOptions> & { reader?: SitesOptions["reader"]; web?: WebsiteReaderOptions; store?: Store } = {}) {
  const clock = { now: START };
  const now = () => clock.now;
  const web = new Map<string, Answer>(Object.entries(SHOP_PAGES));
  const requests: string[] = [];
  const dns = new Map<string, string[]>();
  const down = { dns: false, sites: new Set<string>() };
  const mails: Mail[] = [];
  const mail = { fail: false };
  const errors: unknown[] = [];
  const store = change.store ?? new MemoryStore();
  const audit = createAuditLog({ store, now });
  const hooks: { onRequest?: (url: string) => Promise<void> | void } = {};
  const reader = createWebsiteReader({
    now,
    resolver: async (host) => (host.startsWith("internal.") ? ["10.0.0.5"] : ["93.184.216.34"]),
    fetchImpl: async (url) => {
      requests.push(url);
      await hooks.onRequest?.(url);
      if (down.sites.has(new URL(url).hostname)) throw new Error("refused");
      const found = web.get(url);
      const answer = found === undefined ? { status: 404, body: "" } : typeof found === "string" ? { body: found } : found;
      const headers = new Map([["content-type", answer.type ?? "text/html"]]);
      if (answer.location) headers.set("location", answer.location);
      return {
        url,
        status: answer.status ?? 200,
        headers: { get: (name: string) => headers.get(name) ?? null },
        text: async () => answer.body ?? "",
      };
    },
    ...change.web,
  });
  const claims = new SiteClaims({
    store,
    now,
    lookupTxt: async (name) => {
      if (down.dns) throw new Error("SERVFAIL");
      const values = dns.get(name) ?? [];
      return { agreed: values, seen: values };
    },
    fetchText: async () => ({ status: 404, text: "" }),
    fetchPage: async (url) => {
      if (down.sites.has(new URL(url).hostname)) throw new Error("refused");
      const found = web.get(url);
      return typeof found === "string" ? { status: 200, text: found } : { status: found?.status ?? 404, text: found?.body ?? "" };
    },
  });
  const make = (extra: Partial<SitesOptions> = {}) =>
    createSites({
      store,
      claims,
      audit,
      reader,
      now,
      sleep: () => new Promise((resolve) => setTimeout(resolve, 1)),
      mailer: {
        async send(item) {
          if (mail.fail) throw new Error("mail is down");
          mails.push(item);
        },
      },
      contactOf: async (id) => `${id}@mail.example`,
      publicUrl: "https://xvois.com",
      refreshMs: 0,
      onError: (error) => errors.push(error),
      ...change,
      ...extra,
    });
  const sites = make();
  const { service } = sites;

  const setUp = async (account = "ana", url = `https://${SHOP}`) => {
    const preview = await service.preview({ url, client: "1.1.1.1" });
    return service.create(person(account), preview.id);
  };
  const prove = async (account = "ana", domain = SHOP) => {
    const { claim } = await service.get(person(account), domain);
    dns.set(claim.dns.name, [claim.dns.value]);
    return service.verify(person(account), domain, "dns-txt");
  };
  const goLive = async (account = "ana", statements: OwnerStatement[] = []) => {
    await setUp(account);
    await service.approve(person(account), SHOP, everything(await prove(account), statements));
    return service.publish(person(account), SHOP);
  };
  /** The answer that a visitor gets, or undefined when there is no agent. */
  const visit = async (question: string, domain = SHOP) => {
    const { answerQuestion } = await import("../src/site-answer.js");
    const site = await sites.live.find(domain);
    return site && (await answerQuestion(question, site.approved(), site.name));
  };
  return {
    clock,
    web,
    requests,
    dns,
    down,
    mails,
    mail,
    errors,
    store,
    audit,
    claims,
    reader,
    hooks,
    sites,
    service,
    make,
    setUp,
    prove,
    goLive,
    visit,
  };
}

export type World = ReturnType<typeof world>;

export const person = (accountId = "ana", authenticatedAt = START): HumanActor => ({
  kind: "human",
  accountId,
  sessionId: "s",
  authenticatedAt,
});
export const agent = (change: Partial<AgentActor> = {}): AgentActor => ({
  kind: "agent",
  accountId: "ana",
  clientId: "c",
  grantId: "g",
  scopes: ["sites:read", "sites:refresh", "sites:pause"],
  domains: "all",
  ...change,
});

export const everything = ({ pages, offers }: SiteDetails, statements: OwnerStatement[] = []): ApprovalInput => ({
  pages: pages.map(({ url, fingerprint }) => ({ url, fingerprint })),
  offers: offers.filter(({ approvable }) => approvable).map(({ id, fingerprint }) => ({ id, fingerprint })),
  statements,
});
