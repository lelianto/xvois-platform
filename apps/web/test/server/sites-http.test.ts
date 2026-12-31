import type { Preview, SiteDetails } from "@xvois/onboarding";
import { describe, expect, it, vi } from "vitest";
import { DAY, everything, person, SHOP, START, world } from "../../../../packages/onboarding/test/world.js";
import { createApi } from "../../lib/server/api.js";
import type { SitePicture } from "../../lib/server/site-picture.js";
import { createOperationHttp, createSitesHttp } from "../../lib/server/sites-http.js";

const ORIGIN = "https://xvois.com";
const SECRET = "s".repeat(40);

function setup(change: { signedIn?: string; authenticatedAt?: number } = {}) {
  const w = world();
  const who = { account: change.signedIn ?? "ana", at: change.authenticatedAt };
  const errors: unknown[] = [];
  const pictures = new Map<string, SitePicture>();
  const api = createApi({
    publicUrl: ORIGIN,
    sessions: {
      read: async () =>
        who.account
          ? {
              account: { id: who.account, email: "a@mail.example", createdAt: "2026-12-24T08:00:00.000Z" },
              actor: person(who.account, who.at ?? w.clock.now),
            }
          : undefined,
    },
    onError: (error) => errors.push(error),
  });
  const http = createSitesHttp({
    api,
    sites: w.service,
    report: w.sites.report,
    click: w.sites.click,
    pictures: { read: async (origin) => pictures.get(origin) },
  });
  const send = (method: string, body?: unknown, headers: Record<string, string> = {}) =>
    new Request(`${ORIGIN}/api/sites`, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json", "x-forwarded-for": "1.1.1.1", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { ...w, http, send, who, errors, pictures };
}

const read = async <T = object>(response: Response) => ({ status: response.status, ...((await response.json()) as T) });

describe("the routes of the site pages", () => {
  it("carry an owner from an address to a live agent and back", async () => {
    const { http, send, dns, sites } = setup();
    const preview = await read<Preview>(await http.preview(send("POST", { url: SHOP })));
    expect(preview).toMatchObject({ status: 200, domain: SHOP });
    expect(await read(await http.getPreview(send("GET"), preview.id))).toEqual(preview);
    expect(await read(await http.askPreview(send("POST", { question: "Can I return a lamp?" }), preview.id))).toMatchObject({
      answered: true,
    });

    const made = await read<SiteDetails>(await http.create(send("POST", { previewId: preview.id })));
    expect(made).toMatchObject({ status: 200, state: "unverified" });
    expect(await read(await http.verify(send("POST", { method: "dns-txt" }), SHOP))).toMatchObject({
      status: 422,
      error: { code: "DOMAIN_VERIFICATION_FAILED", problem: expect.any(String) },
    });
    expect(await read(await http.look(send("POST", { method: "html-meta" }), SHOP))).toEqual({ status: 200, problem: "TAG_NOT_FOUND" });
    // Nobody can bring a token of their own.
    expect((await http.look(send("POST", { method: "html-meta", token: "a".repeat(48) }), SHOP)).status).toBe(400);
    dns.set(made.claim.dns.name, [made.claim.dns.value]);
    const { site: proven } = await read<{ site: SiteDetails }>(await http.look(send("POST", { method: "dns-txt" }), SHOP));
    expect(proven).toMatchObject({ state: "draft", ownership: { status: "verified" } });
    expect(await read(await http.verify(send("POST", { method: "dns-txt" }), SHOP))).toMatchObject({ status: 200, state: "draft" });

    const input = everything(proven);
    const wrong = { ...input, pages: input.pages.map((item) => ({ ...item, fingerprint: "0".repeat(64) })) };
    expect(await read(await http.approve(send("PUT", wrong), SHOP))).toMatchObject({ status: 409, error: { code: "CONFLICT" } });
    expect(await read(await http.approve(send("PUT", input), SHOP))).toMatchObject({ status: 200, state: "draft" });
    expect(await read(await http.ask(send("POST", { question: "How much is the sea lamp?" }), SHOP))).toMatchObject({ answered: true });
    expect(await read(await http.publish(send("POST", {}), SHOP))).toMatchObject({ status: 200, state: "live" });
    expect(await sites.live.find(SHOP)).toBeDefined();
    expect(await read(await http.list(send("GET")))).toMatchObject({ sites: [{ domain: SHOP, state: "live" }] });
    expect(await read(await http.get(send("GET"), SHOP))).toMatchObject({ domain: SHOP });
    expect(await read(await http.refresh(send("POST", {}), SHOP))).toMatchObject({ status: 200 });
    expect(await read(await http.pause(send("POST", {}), SHOP))).toMatchObject({ state: "paused" });
    expect(await read(await http.remove(send("DELETE"), SHOP))).toEqual({ status: 200, removed: true });
    expect(await read(await http.get(send("GET"), SHOP))).toMatchObject({ status: 404, error: { code: "NOT_FOUND" } });
  });

  it("turn the automatic updates off and on for the owner, and take nothing else", async () => {
    const { http, send, who, goLive } = setup();
    await goLive();
    expect(await read(await http.updates(send("PUT", { automatic: false }), SHOP))).toMatchObject({ status: 200, automaticUpdates: false });
    expect(await read(await http.get(send("GET"), SHOP))).toMatchObject({ automaticUpdates: false });
    for (const body of [{}, { automatic: "no" }, { automatic: true, readAt: "now" }]) {
      expect((await http.updates(send("PUT", body), SHOP)).status).toBe(400);
    }
    expect((await http.updates(send("PUT", { automatic: true }, { origin: "https://evil.example" }), SHOP)).status).toBe(403);
    who.account = "bob";
    expect((await http.updates(send("PUT", { automatic: true }), SHOP)).status).toBe(404);
    who.account = "";
    expect((await http.updates(send("PUT", { automatic: true }), SHOP)).status).toBe(401);
    who.account = "ana";
    expect(await read(await http.updates(send("PUT", { automatic: true }), SHOP))).toMatchObject({ automaticUpdates: true });
  });

  it("starts a manual draft without crawling a site that refuses the reader", async () => {
    const w = setup();
    w.down.sites.add(SHOP);
    expect((await w.http.preview(w.send("POST", { url: SHOP }))).status).toBe(422);
    const visited = w.requests.length;
    const input = { url: SHOP, manual: true };
    const preview = await read<Preview>(await w.http.preview(w.send("POST", input)));
    expect(preview).toMatchObject({ status: 200, domain: SHOP, manual: true, pages: [], offers: [] });
    expect(await read(await w.http.preview(w.send("POST", input)))).toEqual(preview);
    expect(w.requests).toHaveLength(visited);
    expect((await w.http.preview(w.send("POST", { ...input, url: "127.0.0.1" }))).status).toBe(400);

    const draft = await read<SiteDetails>(await w.http.create(w.send("POST", { previewId: preview.id })));
    expect(draft).toMatchObject({ status: 200, state: "unverified", manual: true });
    expect((await w.http.publish(w.send("POST", {}), SHOP)).status).toBe(422);
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
    w.dns.set(draft.claim.dns.name, [draft.claim.dns.value]);
    expect((await w.http.verify(w.send("POST", { method: "dns-txt" }), SHOP)).status).toBe(200);
    const stated = {
      pages: [],
      offers: [],
      statements: [{ kind: "price", title: "Pot of tea", amount: 700, currency: "USD", period: "once" }],
    };
    expect((await w.http.approve(w.send("PUT", stated), SHOP)).status).toBe(200);
    expect((await w.http.publish(w.send("POST", {}), SHOP)).status).toBe(200);
    expect((await w.sites.live.find(SHOP))?.approved().offers).toMatchObject([
      { title: "Pot of tea", source: { adapter: "owner" }, price: { amount: { currency: "USD", amount: 700 } } },
    ]);
    w.down.sites.delete(SHOP);
    const crawled = await read<Preview>(await w.http.preview(w.send("POST", { url: SHOP })));
    expect(crawled.id).not.toBe(preview.id);
    expect(crawled.pages.length).toBeGreaterThan(0);
    expect(await read(await w.http.refresh(w.send("POST", {}), SHOP))).not.toHaveProperty("manual");
  });

  it("give the picture of a website to its owner only", async () => {
    const { http, send, who, goLive, pictures } = setup();
    await goLive();
    const none = await http.picture(send("GET"), SHOP);
    expect(none.status).toBe(204);
    pictures.set(`https://${SHOP}`, { type: "image/png", body: new Uint8Array([1, 2, 3]) });
    const shown = await http.picture(send("GET"), SHOP);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(shown.headers.get("cache-control")).toBe("private, max-age=86400");
    expect([...new Uint8Array(await shown.arrayBuffer())]).toEqual([1, 2, 3]);
    who.account = "bob";
    expect((await http.picture(send("GET"), SHOP)).status).toBe(404);
    who.account = "";
    expect((await http.picture(send("GET"), SHOP)).status).toBe(401);
  });

  it("need a session, and a recent one to remove a site", async () => {
    const { http, send, who, goLive, clock } = setup();
    await goLive();
    who.at = START;
    clock.now = START + DAY;
    expect(await read(await http.remove(send("DELETE"), SHOP))).toMatchObject({ status: 403, error: { code: "STEP_UP_REQUIRED" } });
    who.account = "bob";
    expect((await http.get(send("GET"), SHOP)).status).toBe(404);
    who.account = "";
    for (const response of [
      http.list(send("GET")),
      http.create(send("POST", { previewId: "x" })),
      http.get(send("GET"), SHOP),
      http.approve(send("PUT", { pages: [], offers: [], statements: [] }), SHOP),
      http.publish(send("POST", {}), SHOP),
      http.results(send("GET"), SHOP),
      http.remove(send("DELETE"), SHOP),
    ]) {
      expect((await response).status).toBe(401);
    }
  });

  it("refuse other origins and unknown fields", async () => {
    const { http, send } = setup();
    expect((await http.preview(send("POST", { url: SHOP }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await http.preview(send("POST", { url: SHOP, client: "9.9.9.9" }))).status).toBe(400);
    expect((await http.verify(send("POST", { method: "none" }), SHOP)).status).toBe(400);
    expect(await read(await http.preview(send("POST", { url: "http://127.0.0.1" })))).toMatchObject({ status: 400 });
  });

  it("count previews by the address that the server saw, not by what the client says", async () => {
    const { http, send } = setup();
    for (let index = 0; index < 10; index += 1) {
      await http.preview(send("POST", { url: `missing${index}.example` }, { "x-forwarded-for": `9.9.9.${index}, 1.1.1.1` }));
    }
    expect((await http.preview(send("POST", { url: SHOP }))).status).toBe(429);
  });

  it("take clicks from a page of ours only, and show the owner the number", async () => {
    const { http, send, who, goLive } = setup();
    await goLive("ana", [{ kind: "link", to: "https://pay.example/lamp" }]);
    who.account = "";
    expect(await read(await http.click(send("POST", { domain: SHOP })))).toEqual({ status: 200, received: true });
    expect((await http.click(send("POST", { domain: SHOP }, { origin: "https://evil.example" }))).status).toBe(403);
    expect(await read(await http.click(send("POST", { domain: "nobody.example" })))).toEqual({ status: 200, received: true });
    who.account = "ana";
    expect(await read(await http.results(send("GET"), SHOP))).toMatchObject({ status: 200, days: 30, page: { clicks: 1 } });
    who.account = "bob";
    expect((await http.results(send("GET"), SHOP)).status).toBe(404);
  });

  it("take reports from anybody", async () => {
    const { http, send, who, store } = setup();
    who.account = "";
    expect(await read(await http.report(send("POST", { domain: SHOP, reason: " Not real " })))).toEqual({ status: 200, received: true });
    expect((await store.list("site_reports")).map(({ data }) => data)).toMatchObject([{ domain: SHOP, reason: "Not real" }]);
    expect((await http.report(send("POST", { domain: SHOP, reason: "" }))).status).toBe(400);
  });
});

describe("the routes of the operator", () => {
  const request = (token?: string, body?: unknown) =>
    new Request(`${ORIGIN}/api/internal/x`, {
      method: "POST",
      ...(token === undefined ? {} : { headers: { authorization: token } }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const make = (env: Record<string, string | undefined>) => {
    const w = world();
    const errors: unknown[] = [];
    return { ...w, errors, http: createOperationHttp({ env, tools: () => w.sites, onError: (error) => errors.push(error) }) };
  };

  it("look like nothing without the right secret", async () => {
    const both = { XVOIS_JOB_TOKEN: SECRET, XVOIS_OPERATOR_TOKEN: "o".repeat(40) };
    for (const [env, token] of [
      [{}, undefined],
      [{}, "Bearer "],
      [{ XVOIS_JOB_TOKEN: "" }, "Bearer undefined"],
      [{ XVOIS_JOB_TOKEN: "short" }, "Bearer short"],
      [both, undefined],
      [both, `Bearer ${SECRET}x`],
      [both, SECRET],
      [both, `Bearer ${both.XVOIS_OPERATOR_TOKEN}`],
    ] as const) {
      const { http } = make(env);
      expect((await http.daily(request(token))).status, JSON.stringify([env, token])).toBe(404);
    }
    const { http, errors } = make({ ...both, XVOIS_JOB_TOKEN: "short" });
    expect((await http.decide(request(`Bearer ${SECRET}`, { action: "stop", reason: "x" }), SHOP)).status).toBe(404);
    await http.daily(request("Bearer short"));
    expect(String(errors[0])).toContain("XVOIS_JOB_TOKEN");
    expect(String(errors[0])).not.toContain("short");
  });

  it("run the daily job, and stop and allow a site", async () => {
    const w = make({ XVOIS_JOB_TOKEN: SECRET, XVOIS_OPERATOR_TOKEN: SECRET });
    await w.goLive();
    w.clock.now += DAY;
    expect(await read(await w.http.daily(request(`Bearer ${SECRET}`)))).toMatchObject({ status: 200, checked: 1, failed: 0, more: false });
    const decide = async (body: unknown, domain = SHOP) => read(await w.http.decide(request(`Bearer ${SECRET}`, body), domain));
    expect(await decide({ action: "stop", reason: "Pretends to be a bank" })).toMatchObject({ status: 200, action: "stop" });
    expect(await w.sites.live.find(SHOP)).toBeUndefined();
    expect(await decide({ action: "allow", reason: "Checked" })).toMatchObject({ status: 200 });
    expect(await w.sites.live.find(SHOP)).toBeDefined();
    expect(await decide({ action: "hide", reason: "The owner asked" })).toMatchObject({ status: 200, hidden: true });
    expect(await w.sites.glances.shown([SHOP, "other.example"])).toEqual(new Set(["other.example"]));
    expect(await w.sites.live.find(SHOP)).toBeDefined();
    expect(await decide({ action: "show", reason: "Came back" })).toMatchObject({ status: 200, hidden: false });
    expect((await w.sites.glances.shown([SHOP])).has(SHOP)).toBe(true);
    expect(await decide({ action: "remove", reason: "x" })).toMatchObject({ status: 400 });
    expect(await decide({ action: "stop", reason: "x" }, "no domain")).toMatchObject({ status: 400 });
  });

  it("reconciles live checkout only through the authenticated daily job", async () => {
    const w = make({ XVOIS_JOB_TOKEN: SECRET });
    const checkout = vi.fn(async () => ({ checked: 1, verified: 1, closed: 0, retry: 0 }));
    const http = createOperationHttp({ env: { XVOIS_JOB_TOKEN: SECRET }, tools: () => w.sites, checkout });
    expect((await http.daily(request("Bearer wrong"))).status).toBe(404);
    expect(checkout).not.toHaveBeenCalled();
    expect(await read(await http.daily(request(`Bearer ${SECRET}`)))).toMatchObject({ checkout: { verified: 1 } });
    expect(checkout).toHaveBeenCalledOnce();
  });

  it("logs a Cloud Run heartbeat only after an authenticated scheduler batch completes", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const w = make({ XVOIS_JOB_TOKEN: SECRET, K_SERVICE: "xvois-web" });
      await w.goLive();
      w.clock.now += DAY;
      expect((await w.http.daily(request("Bearer wrong"))).status).toBe(404);
      expect(log).not.toHaveBeenCalled();

      expect((await w.http.daily(request(`Bearer ${SECRET}`))).status).toBe(200);
      expect(log).toHaveBeenCalledOnce();
      const summary = JSON.parse(String(log.mock.calls[0]?.[0]));
      expect(summary).toMatchObject({
        severity: "INFO",
        message: "sites daily batch completed",
        checked: 1,
        read: 1,
        changed: 0,
        unread: 0,
        failed: 0,
        more: false,
      });
      expect(JSON.stringify(summary)).not.toContain(SECRET);
      expect(JSON.stringify(summary)).not.toContain(SHOP);
    } finally {
      log.mockRestore();
    }
  });
});
