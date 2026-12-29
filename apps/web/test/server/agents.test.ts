import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createA2aClient, type A2aFetchImpl } from "@xvois/protocol-adapters";
import { verifyQuote } from "@xvois/trust";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approveAgent, publishAgent, refreshAgents } from "../../../cli/src/live-agent.js";
import { compileSite, type CompileOptions } from "../../../cli/src/pipeline.js";
import { createSellerAgents } from "../../lib/server/agents.js";
import { createCommerce } from "../../lib/server/commerce.js";
import { createCommerceHttp, type CommerceHttp } from "../../lib/server/http.js";
import { createSellerDirectory, deriveSellerKey, publicKeyOf } from "../../lib/server/sellers.js";

const NOW = Date.parse("2026-12-23T08:00:00.000Z");
const DAY = 86_400_000;
const MASTER_KEY = Buffer.alloc(32, 7).toString("base64");
const SITE = "https://xvois.com";
const HOTEL = "harbor-hotel.example";
const STUDIO = "yoga-studio.example";

/** Two unrelated sites: one sells rooms per night in dollars, the other has no prices at all. */
const start = () => ({
  [HOTEL]: `<html><head><title>Harbor Hotel | Rooms by the sea</title>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Sea room","description":"Room with a sea view",
    "offers":{"@type":"Offer","price":"80.00","priceCurrency":"USD","availability":"https://schema.org/InStock"}}</script></head>
    <body><h1>Harbor Hotel</h1><p>Guests can cancel free of charge until two days before arrival.</p></body></html>`,
  [STUDIO]: `<html><head><title>Kelas harian | Yoga Studio</title></head>
    <body><h1>Studio Tenang</h1><p>Kelas yoga pagi mulai pukul 07.00 setiap hari Senin.</p></body></html>`,
});

let sites: Record<string, string>;
let down: Set<string>;
let now: number;
let work: string;
let sellersDir: string;
let http: CommerceHttp;
let logged: unknown[];
let livePrice: number | undefined;

const compile = (): CompileOptions => ({
  now: new Date(now).toISOString(),
  resolver: async () => ["93.184.216.34"],
  fetchImpl: (async (input: string | URL) => {
    const url = new URL(input);
    if (down.has(url.hostname)) return new Response("down", { status: 503, headers: { "content-type": "text/html" } });
    const html = url.pathname === "/" ? sites[url.hostname] : undefined;
    return new Response(html ?? "missing", { status: html ? 200 : 404, headers: { "content-type": "text/html" } });
  }) as unknown as NonNullable<CompileOptions["fetchImpl"]>,
});

beforeEach(async () => {
  livePrice = undefined;
  sites = start();
  down = new Set();
  now = NOW;
  logged = [];
  work = await mkdtemp(join(tmpdir(), "xvois-agents-"));
  sellersDir = join(work, "sellers");
  await mkdir(sellersDir);
  const sellers = createSellerDirectory({
    root: sellersDir,
    keyFor: (domain) => deriveSellerKey(MASTER_KEY, domain),
    now: () => now,
    onError: (error) => logged.push(error),
  });
  const commerce = createCommerce({ sellers, now: () => now });
  http = createCommerceHttp({
    commerce,
    agents: createSellerAgents({
      sellers,
      commerce,
      siteUrl: SITE,
      sellerAvailability: async () =>
        livePrice === undefined
          ? undefined
          : { state: "in_stock", checkedAt: new Date(now).toISOString(), unitPrice: { amount: livePrice, currency: "USD" } },
    }),
    siteUrl: SITE,
    now: () => now,
    onError: (error) => logged.push(error),
  });
});
afterEach(() => rm(work, { recursive: true, force: true }));

async function compileTo(domain: string): Promise<string> {
  const dir = join(work, domain);
  const { artifacts } = await compileSite(`https://${domain}/`, compile());
  for (const [path, content] of Object.entries(artifacts)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), content, "utf8");
  }
  return dir;
}

async function joinSite(domain: string): Promise<void> {
  const bundleDir = await compileTo(domain);
  const at = new Date(now).toISOString();
  await approveAgent({
    bundleDir,
    owner: "Test owner",
    domainVerification: { domain, method: "well-known", tokenHash: "a".repeat(64), verifiedAt: at },
    includePrices: true,
    now: at,
  });
  await publishAgent({ bundleDir, sellersDir, now: at });
  now += 30_000;
}

/** Another company's agent: it knows only the address of the card. */
const network: A2aFetchImpl = async (url, init) => {
  const [, , domain = "", file] = new URL(url).pathname.split("/");
  const request = new Request(url, init as RequestInit);
  return file === "a2a" ? http.agents.a2a(request, domain) : http.agents.card(request, domain);
};
const agentOf = (domain: string) =>
  createA2aClient({ agentUrl: `${SITE}/agents/${domain}/agent-card.json`, fetchImpl: network, headers: { "x-forwarded-for": domain } });
async function ask(domain: string, question: string) {
  const result = await agentOf(domain).send({ data: question });
  if (result.kind !== "message") throw new Error("expected a message");
  return { text: result.message.parts[0]?.text ?? "", data: result.data as { answered: boolean; sources: string[] } };
}
const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => "no error",
    (error: Error & { details?: { reason?: string; httpStatus?: number } }) => error.details?.reason ?? error.details?.httpStatus,
  );
const domains = async () =>
  ((await (await http.agents.list(new Request(`${SITE}/agents`))).json()) as { agents: Array<{ domain: string }> }).agents.map(
    (agent) => agent.domain,
  );

describe("a live agent for every approved website", () => {
  it("answers other agents for two different sites as soon as their folders appear", async () => {
    expect(await domains()).toEqual([]);
    await joinSite(HOTEL);
    await joinSite(STUDIO);
    expect(await domains()).toEqual([HOTEL, STUDIO]);

    const price = await ask(HOTEL, "How much is the sea room?");
    expect(price.data).toMatchObject({ answered: true, sources: [`https://${HOTEL}/`] });
    expect(price.text).toContain("Sea room: USD 80.00");
    expect((await ask(HOTEL, "Can I cancel?")).text).toContain("until two days before arrival");

    const yoga = await ask(STUDIO, "Kelas yoga mulai pukul berapa?");
    expect(yoga.data.answered).toBe(true);
    expect(yoga.text).toContain("07.00");
    expect((await agentOf(STUDIO).getAgentCard()).name).toBe("Yoga Studio");
    expect(logged).toEqual([]);
  });

  it("keeps sellers apart and says so when it does not know", async () => {
    await joinSite(HOTEL);
    await joinSite(STUDIO);
    const answer = await ask(STUDIO, "How much is the sea room?");
    expect(answer.data.answered).toBe(false);
    expect(answer.text).not.toContain("80");
    expect((await ask(HOTEL, "Do you sell helicopters?")).data).toMatchObject({ answered: false, sources: [] });
  });

  it("finds approved offers and distinguishes catalog observations from live availability", async () => {
    await joinSite(HOTEL);
    const agent = agentOf(HOTEL);
    const found = (await agent.send({
      data: { action: "search_offers", query: "sea room", maxUnitPrice: { amount: 8_000, currency: "USD" } },
    })) as { data: { offers: Array<{ id: string }> } };
    expect(found.data.offers).toHaveLength(1);
    const offerId = found.data.offers[0]?.id;
    const tooExpensive = await agent.send({
      data: { action: "search_offers", query: "sea room", maxUnitPrice: { amount: 7_999, currency: "USD" } },
    });
    expect(tooExpensive).toMatchObject({ data: { offers: [] } });
    const availability = await agent.send({ data: { action: "check_availability", offerId } });
    expect(availability).toMatchObject({
      data: { availability: { state: "unknown", basis: "catalog_snapshot", observed: { state: "in_stock" } } },
    });
  });

  it("checks the seller's current data before issuing quotes and stops after a price change", async () => {
    await joinSite(HOTEL);
    const agent = agentOf(HOTEL);
    const result = (await agent.send({ data: { action: "list_offers" } })) as { data: { offers: Array<{ id: string }> } };
    const offerId = result.data.offers[0]?.id;
    livePrice = 8_000;
    expect(await agent.send({ data: { action: "request_quote", offerId } })).toMatchObject({
      data: { availability: { state: "in_stock", basis: "seller_live", priceChanged: false } },
    });
    livePrice = 8_100;
    expect(await agent.send({ data: { action: "check_availability", offerId } })).toMatchObject({
      data: { availability: { unitPrice: { amount: 8_100, currency: "USD" }, priceChanged: true } },
    });
    await expect(agent.send({ data: { action: "request_quote", offerId } })).rejects.toThrow(/approved price has changed/);
  });

  it("answers a tax follow-up for the approved offer in context", async () => {
    await joinSite(HOTEL);
    const agent = agentOf(HOTEL);
    const first = (await agent.send({ data: "How much is the sea room?" })) as { data: { offerIds: string[] } };
    const offerId = first.data.offerIds[0];
    const answer = await agent.send({ data: { action: "ask", question: "Kalau yang itu, pajaknya sudah termasuk?", offerId } });
    expect(answer).toMatchObject({
      message: { parts: [{ text: "Informasi pajak untuk Sea room belum tersedia." }, { data: { answered: true, offerIds: [offerId] } }] },
    });
  });

  it("signs quotes with a key of the seller's own", async () => {
    await joinSite(HOTEL);
    const { data } = (await agentOf(HOTEL).send({ data: { action: "list_offers" } })) as { data: { offers: Array<{ id: string }> } };
    const offerId = data.offers[0]?.id ?? "";
    const result = (await agentOf(HOTEL).send({ data: { action: "request_quote", offerId } })) as { data: { quote: unknown } };
    const keys = (await (await http.agents.keys(new Request(SITE), HOTEL)).json()) as { keys: Array<{ publicKey: string }> };
    const check = (publicKey: string) =>
      verifyQuote(result.data.quote, { now: new Date(now), publicKey, expected: { domain: HOTEL } }).valid;
    expect(check(keys.keys[0]?.publicKey ?? "")).toBe(true);
    expect(check(publicKeyOf(deriveSellerKey(MASTER_KEY, STUDIO).privateKey))).toBe(false);
  });

  it("is found from a card on the seller's own domain, when the caller trusts the host", async () => {
    await joinSite(HOTEL);
    const card = await (await http.agents.card(new Request(SITE), HOTEL)).text();
    const fetchImpl: A2aFetchImpl = async (url, init) => (new URL(url).hostname === HOTEL ? new Response(card) : network(url, init));
    const options = { agentUrl: `https://${HOTEL}`, fetchImpl };
    const answer = await createA2aClient({ ...options, trustedEndpointOrigins: [SITE] }).send({ data: "Can I cancel?" });
    expect(JSON.stringify(answer)).toContain("two days");
    await expect(createA2aClient(options).send({ data: "Can I cancel?" })).rejects.toThrow("another origin");
  });
});

describe("what does not become an agent", () => {
  it("refuses a site the owner did not approve, even when its files are in the folder", async () => {
    const dir = await compileTo(HOTEL);
    await expect(publishAgent({ bundleDir: dir, sellersDir })).rejects.toMatchObject({ code: "OWNER_APPROVAL_INVALID" });
    await publishByHand(dir, HOTEL);
    expect(await domains()).toEqual([]);
    expect(await failure(ask(HOTEL, "Can I cancel?"))).toBe(404);
  });

  it("refuses files that speak for another domain, and leaves the other agents running", async () => {
    await joinSite(HOTEL);
    await publishByHand(join(sellersDir, HOTEL), "bank.example");
    expect(await domains()).toEqual([HOTEL]);
    expect(await failure(ask("bank.example", "Can I cancel?"))).toBe(500);
    expect(logged.length).toBeGreaterThan(0);
  });

  it("never quotes a text or a price that was changed after the approval", async () => {
    await joinSite(HOTEL);
    for (const [file, from, to] of [
      ["pages.json", "two days", "two years"],
      ["offers.json", "8000", "100"],
    ] as const) {
      const path = join(sellersDir, HOTEL, file);
      const before = await readFile(path, "utf8");
      expect(before).toContain(from);
      await writeFile(path, before.replaceAll(from, to), "utf8");
    }
    now += 30_000;
    expect(await domains()).toEqual([]);
  });

  it("stops when the approval runs out", async () => {
    await joinSite(HOTEL);
    now += 31 * DAY;
    expect(await domains()).toEqual([]);
    expect(await failure(ask(HOTEL, "How much is the sea room?"))).toBe(404);
  });
});

describe("refresh", () => {
  const refresh = async () => {
    const result = await refreshAgents({ sellersDir, compile: compile() });
    now += 30_000;
    return result;
  };

  it("stops using a price that changed on the site until the owner approves it", async () => {
    await joinSite(HOTEL);
    expect(await refresh()).toEqual([{ domain: HOTEL, status: "updated", notes: [] }]);
    expect((await ask(HOTEL, "How much is the sea room?")).data.answered).toBe(true);

    sites[HOTEL] = (sites[HOTEL] ?? "").replace("80.00", "95.00");
    const [result] = await refresh();
    expect(result?.notes.join(" ")).toContain("changed after the seller approved it");
    const answer = await ask(HOTEL, "How much is the sea room?");
    expect(answer.data.answered).toBe(false);
    expect(answer.text).not.toMatch(/80|95/);
    expect((await ask(HOTEL, "Can I cancel?")).data.answered).toBe(true);
  });

  it("keeps the approved data while the site is down", async () => {
    await joinSite(HOTEL);
    down.add(HOTEL);
    expect(await refresh()).toMatchObject([{ domain: HOTEL, status: "kept" }]);
    expect((await ask(HOTEL, "How much is the sea room?")).data.answered).toBe(true);
  });
});

async function publishByHand(from: string, domain: string): Promise<void> {
  await cp(from, join(sellersDir, domain), { recursive: true });
  now += 30_000;
}
