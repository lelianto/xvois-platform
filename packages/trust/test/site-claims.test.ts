import { describe, expect, it } from "vitest";
import type { FetchLike } from "@xvois/shared";
import { MemoryStore } from "@xvois/store";
import {
  createDomainChallenge,
  createTxtLookup,
  parseVerifiableSite,
  SiteClaims,
  verifyDnsTxtDomain,
  verifyWellKnownDomain,
  type TxtLookup,
} from "../src/index.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A small internet: DNS records and files that a test can change, and that everybody can read. */
function world() {
  const clock = { now: Date.parse("2026-12-24T08:00:00.000Z") };
  const dns = new Map<string, string[]>();
  const files = new Map<string, { status: number; text: string }>();
  const pages = new Map<string, { status: number; text: string; location?: string }>();
  const down = { dns: false, site: false };
  const store = new MemoryStore();
  let onLookup: (() => Promise<void>) | undefined;
  const claims = new SiteClaims({
    store,
    now: () => clock.now,
    lookupTxt: async (name) => {
      const hook = onLookup;
      onLookup = undefined;
      await hook?.();
      if (down.dns) throw new Error("SERVFAIL");
      const values = dns.get(name) ?? [];
      return { agreed: values, seen: values };
    },
    fetchText: async (url) => {
      if (down.site) throw new Error("timeout");
      return files.get(url) ?? { status: 404, text: "" };
    },
    fetchPage: async (url) => {
      if (down.site) throw new Error("timeout");
      return pages.get(url) ?? { status: 404, text: "" };
    },
  });
  const publish = async (account: string, site = "https://shop.example") => {
    const { dns: record } = await claims.start(account, site);
    dns.set(record.name, [...(dns.get(record.name) ?? []), record.value]);
    return record;
  };
  const own = async (account: string) => {
    const record = await publish(account);
    await claims.verify(account, "https://shop.example", "dns-txt");
    return record;
  };
  return { clock, dns, files, pages, down, store, claims, publish, own, duringLookup: (run: () => Promise<void>) => (onLookup = run) };
}

const SITE = "https://shop.example";
const RECORD = "_xvois-challenge.shop.example";

describe("addresses that can be verified", () => {
  it.each([
    ["another port", "https://shop.example:8443"],
    ["a public suffix", "https://co.id"],
    ["a shared hosting domain", "https://github.io"],
    ["an IP address", "https://93.184.216.34"],
    ["a single word", "https://intranet"],
    ["this computer", "http://localhost:3000"],
    ["a user name", "https://owner@shop.example"],
  ])("refuses %s", (_name, url) => {
    expect(() => parseVerifiableSite(url)).toThrow(expect.objectContaining({ code: "INVALID_URL" }));
    if (!url.includes("localhost")) expect(() => createDomainChallenge(url)).toThrow();
  });

  it("claims a site on www by its domain, and a hosted site by its own name", () => {
    expect(parseVerifiableSite("http://WWW.Shop.example/path")).toEqual({
      host: "www.shop.example",
      domain: "shop.example",
      origin: "https://www.shop.example",
    });
    expect(parseVerifiableSite("https://toko.co.id").domain).toBe("toko.co.id");
    expect(parseVerifiableSite("https://name.github.io").domain).toBe("name.github.io");
    expect(parseVerifiableSite("https://help.shop.example").domain).toBe("help.shop.example");
  });

  it("reads the file over https only, also when the site address is http", async () => {
    const token = "token-0123456789abcdef";
    const urls: string[] = [];
    const fetchText = async (url: string) => {
      urls.push(url);
      return { status: 200, text: `xvois-domain-verification=${token}` };
    };
    await verifyWellKnownDomain({ siteUrl: "http://shop.example", token, fetchText });
    expect(urls).toEqual(["https://shop.example/.well-known/xvois-domain-verification.txt"]);
    await expect(verifyWellKnownDomain({ siteUrl: "https://shop.example:8443", token, fetchText })).rejects.toMatchObject({
      code: "INVALID_URL",
    });
  });
});

describe("DNS answers", () => {
  const token = "token-0123456789abcdef";
  const value = `xvois-verification=${token}`;
  const lookupWith = (google: unknown, cloudflare: unknown): TxtLookup => {
    const fetchImpl: FetchLike = async (url) => ({
      url,
      status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify(url.startsWith("https://dns.google/") ? google : cloudflare),
    });
    return createTxtLookup({ fetchImpl });
  };
  const found = (data: string) => ({
    Status: 0,
    Answer: [
      { type: 5, data: "alias.example." },
      { type: 16, data },
    ],
  });
  const verify = (lookupTxt: TxtLookup) => verifyDnsTxtDomain({ siteUrl: SITE, token, lookupTxt });

  it("accepts a value that both services return, whole or in quoted pieces", async () => {
    await expect(verify(lookupWith(found(value), found(`"xvois-verification=" "${token}"`)))).resolves.toMatchObject({ method: "dns-txt" });
  });

  it("does not trust one service alone, and does not call the record gone", async () => {
    await expect(verify(lookupWith(found(value), { Status: 3 }))).rejects.toMatchObject({ details: { problem: "DNS_NOT_EVERYWHERE" } });
  });

  it("does not trust an answer with broken DNSSEC", async () => {
    await expect(verify(lookupWith(found(value), { Status: 2 }))).rejects.toMatchObject({ details: { problem: "DNS_UNAVAILABLE" } });
  });
});

describe("claims", () => {
  it("makes the claimant the owner after the record is in place", async () => {
    const { claims, publish } = world();
    await expect(claims.verify("ana", SITE, "dns-txt")).rejects.toMatchObject({ code: "NOT_FOUND" });
    const started = await claims.start("ana", SITE);
    expect(started).toMatchObject({ status: "pending", dns: { name: RECORD, shortName: "_xvois-challenge" } });
    await expect(claims.verify("ana", SITE, "dns-txt")).rejects.toMatchObject({ details: { problem: "DNS_NOT_FOUND" } });
    expect((await publish("ana")).value).toBe(started.dns.value);
    expect(await claims.verify("ana", SITE, "dns-txt")).toMatchObject({ accountId: "ana", epoch: 1, status: "verified" });
    expect(await claims.start("ana", SITE)).toMatchObject({ status: "verified" });
  });

  it("gives a token that was copied from public DNS no value for another account", async () => {
    const { claims, publish, files, dns } = world();
    await publish("ana");
    const mallory = await claims.start("mallory", SITE);
    expect(dns.get(RECORD)).not.toContain(mallory.dns.value);
    await expect(claims.verify("mallory", SITE, "dns-txt")).rejects.toMatchObject({ details: { problem: "DNS_WRONG_VALUE" } });
    files.set(mallory.file.url, { status: 200, text: (await claims.start("ana", SITE)).file.content });
    await expect(claims.verify("mallory", SITE, "well-known")).rejects.toMatchObject({ details: { problem: "FILE_WRONG_CONTENT" } });
    expect(await claims.owner("shop.example")).toBeUndefined();
  });

  it("lets only one of two claims win when both are proven at the same time", async () => {
    const { claims, publish } = world();
    await publish("ana");
    await publish("budi");
    const results = await Promise.allSettled(["ana", "budi"].map((account) => claims.verify(account, SITE, "dns-txt")));
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "CONFLICT" } });
  });

  it("moves a domain only after the old record is gone, and voids the earlier epoch", async () => {
    const { claims, own, publish, dns } = world();
    const old = await own("ana");
    const next = await publish("budi");
    await expect(claims.verify("budi", SITE, "dns-txt")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await claims.owner("shop.example")).toMatchObject({ accountId: "ana", epoch: 1 });

    dns.set(RECORD, [next.value]);
    expect(await claims.verify("budi", SITE, "dns-txt")).toMatchObject({ accountId: "budi", epoch: 2 });
    // The old token is dead, also when the record comes back.
    dns.set(RECORD, [next.value, old.value]);
    await expect(claims.verify("ana", SITE, "dns-txt")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await claims.start("ana", SITE)).dns.value).not.toBe(old.value);
  });

  it("does not move a domain while the old proof cannot be read", async () => {
    const { claims, own, files, down, clock } = world();
    await own("ana");
    const budi = await claims.start("budi", SITE);
    files.set(budi.file.url, { status: 200, text: budi.file.content });
    down.dns = true;
    await expect(claims.verify("budi", SITE, "well-known")).rejects.toMatchObject({ code: "CONFLICT" });
    clock.now += 7 * DAY - HOUR;
    await expect(claims.verify("budi", SITE, "well-known")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps the owner who proved the domain again while someone else was being checked", async () => {
    const { claims, own, publish, dns, clock, duringLookup } = world();
    const old = await own("ana");
    const next = await publish("budi");
    dns.set(RECORD, [next.value]);
    clock.now += 1_000;
    duringLookup(async () => {
      dns.set(RECORD, [next.value, old.value]);
      await claims.verify("ana", SITE, "dns-txt");
    });
    await expect(claims.verify("budi", SITE, "dns-txt")).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await claims.owner("shop.example")).toMatchObject({ accountId: "ana", epoch: 1 });
  });

  it("stops prices when the record is gone and the agent after 72 hours, and recovers", async () => {
    const { claims, own, dns, clock } = world();
    const record = await own("ana");
    dns.delete(RECORD);
    expect(await claims.recheck("shop.example")).toMatchObject({ status: "missing" });
    clock.now += 72 * HOUR - 1;
    expect(await claims.recheck("shop.example")).toMatchObject({ status: "missing" });
    clock.now += 1;
    expect(await claims.owner("shop.example")).toMatchObject({ status: "lapsed" });
    dns.set(RECORD, [record.value]);
    expect(await claims.recheck("shop.example")).toMatchObject({ status: "verified", epoch: 1 });
  });

  it("does not take an outage for a missing record, but not for ever", async () => {
    const { claims, own, down, clock } = world();
    await own("ana");
    down.dns = true;
    clock.now += 6 * DAY;
    expect(await claims.recheck("shop.example")).toMatchObject({ status: "verified" });
    clock.now += DAY;
    expect(await claims.recheck("shop.example")).toMatchObject({ status: "lapsed" });
  });

  it("lets a token run out after 7 days when it was never used", async () => {
    const { claims, publish, clock } = world();
    const first = await publish("ana");
    clock.now += 7 * DAY;
    await expect(claims.verify("ana", SITE, "dns-txt")).rejects.toMatchObject({ details: { problem: "TOKEN_EXPIRED" } });
    expect((await claims.start("ana", SITE)).dns.value).not.toBe(first.value);
  });

  it("counts checks per account, so nobody can lock the real owner out", async () => {
    const { claims, publish, clock } = world();
    await claims.start("mallory", SITE);
    for (let i = 0; i < 10; i += 1) await expect(claims.verify("mallory", SITE, "dns-txt")).rejects.toThrow();
    await expect(claims.verify("mallory", SITE, "dns-txt")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await publish("ana");
    await expect(claims.verify("ana", SITE, "dns-txt")).resolves.toMatchObject({ accountId: "ana" });
    clock.now += HOUR;
    await expect(claims.verify("mallory", SITE, "dns-txt")).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
  });

  it("limits the domains of one account, and frees a place when one is given up", async () => {
    const { claims } = world();
    for (let i = 0; i < 5; i += 1) await claims.start("ana", `https://shop${i}.example`);
    await expect(claims.start("ana", SITE)).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await claims.release("ana", "shop0.example");
    await expect(claims.start("ana", SITE)).resolves.toMatchObject({ status: "pending" });
  });

  it("starts a new epoch after an owner gave the domain up", async () => {
    const { claims, own, publish } = world();
    await own("ana");
    await claims.release("budi", "shop.example");
    expect(await claims.owner("shop.example")).toMatchObject({ accountId: "ana" });
    await claims.release("ana", "shop.example");
    expect(await claims.owner("shop.example")).toBeUndefined();
    await publish("budi");
    expect(await claims.verify("budi", SITE, "dns-txt")).toMatchObject({ epoch: 2 });
  });

  it("says that a DNS panel added the domain twice", async () => {
    const { claims, dns } = world();
    const { dns: record } = await claims.start("ana", SITE);
    dns.set(`${record.name}.shop.example`, [record.value]);
    await expect(claims.verify("ana", SITE, "dns-txt")).rejects.toMatchObject({ details: { problem: "DNS_WRONG_NAME" } });
  });

  it("lets a file prove its exact host only, and not through a redirect", async () => {
    const { claims, files } = world();
    const { file, host } = await claims.start("ana", "https://www.shop.example");
    expect(host).toBe("www.shop.example");
    files.set(file.url, { status: 301, text: "" });
    await expect(claims.verify("ana", "https://www.shop.example", "well-known")).rejects.toMatchObject({
      details: { problem: "FILE_REDIRECTED" },
    });
    files.set(file.url, { status: 200, text: `${file.content}\n` });
    expect(await claims.verify("ana", "https://www.shop.example", "well-known")).toMatchObject({
      domain: "shop.example",
      hosts: ["www.shop.example"],
    });
  });

  describe("with one line on the home page", () => {
    const HOME = `${SITE}/`;
    const html = (head: string, body = "") => ({
      status: 200,
      text: `<!doctype html><html><head>${head}</head><body>${body}</body></html>`,
    });

    it("proves its exact host, and stops counting when the line is gone", async () => {
      const { claims, pages } = world();
      const { tag } = await claims.start("ana", SITE);
      expect(tag).toEqual({ page: HOME, line: expect.stringMatching(/^<meta name="xvois-domain-verification" content="[0-9a-f]{48}">$/) });
      await expect(claims.verify("ana", SITE, "html-meta")).rejects.toMatchObject({ details: { problem: "TAG_NOT_FOUND" } });
      pages.set(HOME, html(`<title>Shop</title>${tag.line}`));
      expect(await claims.verify("ana", SITE, "html-meta")).toMatchObject({ hosts: ["shop.example"], method: "html-meta" });
      pages.set(HOME, html("<title>Shop</title>"));
      expect(await claims.recheck("shop.example")).toMatchObject({ status: "missing" });
    });

    it("gives a copied line no value, and moves the domain only when the old line is gone", async () => {
      const { claims, pages } = world();
      const ana = (await claims.start("ana", SITE)).tag.line;
      const mallory = (await claims.start("mallory", SITE)).tag.line;
      pages.set(HOME, html(ana));
      await expect(claims.verify("mallory", SITE, "html-meta")).rejects.toMatchObject({ details: { problem: "TAG_WRONG_VALUE" } });
      await claims.verify("ana", SITE, "html-meta");
      pages.set(HOME, html(ana + mallory));
      await expect(claims.verify("mallory", SITE, "html-meta")).rejects.toMatchObject({ code: "CONFLICT" });
      pages.set(HOME, html(mallory));
      expect(await claims.verify("mallory", SITE, "html-meta")).toMatchObject({ accountId: "mallory", epoch: 2 });
    });

    it("does not take a line that a visitor wrote on the page", async () => {
      const { claims, pages } = world();
      const { tag } = await claims.start("mallory", SITE);
      pages.set(HOME, html("<title>Shop</title>", `<p>A comment: ${tag.line}</p>`));
      await expect(claims.verify("mallory", SITE, "html-meta")).rejects.toMatchObject({ details: { problem: "TAG_OUTSIDE_HEAD" } });
    });

    it("follows the home page inside the website only", async () => {
      const { claims, pages } = world();
      const { tag } = await claims.start("ana", SITE);
      for (const location of [
        "https://evil.example/",
        "http://shop.example/en",
        "https://www.shop.example/",
        "//evil.example",
        undefined,
      ]) {
        pages.set(HOME, { status: 302, text: "", ...(location ? { location } : {}) });
        for (const page of ["https://evil.example/", "http://shop.example/en", "https://www.shop.example/"])
          pages.set(page, html(tag.line));
        await expect(claims.verify("ana", SITE, "html-meta"), location).rejects.toMatchObject({ details: { problem: "PAGE_REDIRECTED" } });
      }
      pages.set(HOME, { status: 302, text: "", location: "/en" });
      pages.set(`${SITE}/en`, html(tag.line));
      expect(await claims.verify("ana", SITE, "html-meta")).toMatchObject({ status: "verified" });
      pages.set(HOME, { status: 302, text: "", location: "/" });
      expect(await claims.recheck("shop.example")).toMatchObject({ status: "verified" });
    });

    it("does not take an outage for a missing line", async () => {
      const { claims, pages, down } = world();
      pages.set(HOME, html((await claims.start("ana", SITE)).tag.line));
      await claims.verify("ana", SITE, "html-meta");
      down.site = true;
      expect(await claims.recheck("shop.example")).toMatchObject({ status: "verified" });
      down.site = false;
      pages.set(HOME, { status: 503, text: "" });
      expect(await claims.recheck("shop.example")).toMatchObject({ status: "verified" });
    });
  });

  it("looks without a change, and apart from the checks of a person", async () => {
    const { claims, publish, store, clock } = world();
    await claims.start("ana", SITE);
    for (let i = 0; i < 60; i += 1) expect(await claims.look("ana", SITE, "dns-txt")).toMatchObject({ problem: "DNS_NOT_FOUND" });
    await expect(claims.look("ana", SITE, "dns-txt")).rejects.toMatchObject({ code: "RATE_LIMITED" });
    await publish("ana");
    clock.now += HOUR;
    expect(await claims.look("ana", SITE, "dns-txt")).toEqual({ state: "present" });
    expect(await claims.owner("shop.example")).toBeUndefined();
    expect(await store.list("verification_events")).toEqual([]);
    await expect(claims.look("budi", SITE, "dns-txt")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("shows the instructions again without a change, and none after the token ran out", async () => {
    const { claims, clock, own } = world();
    expect(await claims.instructions("ana", SITE)).toBeUndefined();
    const started = await claims.start("ana", SITE);
    expect(await claims.instructions("ana", SITE)).toEqual(started);
    expect(await claims.instructions("budi", SITE)).toBeUndefined();
    clock.now += 7 * DAY;
    expect(await claims.instructions("ana", SITE)).toBeUndefined();
    await own("ana");
    expect(await claims.instructions("ana", SITE)).toMatchObject({ status: "verified" });
  });

  it("tells since when the proof is gone", async () => {
    const { claims, own, dns, clock } = world();
    await own("ana");
    expect(await claims.recheck("shop.example")).not.toHaveProperty("missingSince");
    dns.delete(RECORD);
    const missingSince = new Date(clock.now).toISOString();
    await claims.recheck("shop.example");
    clock.now += HOUR;
    expect(await claims.recheck("shop.example")).toMatchObject({ status: "missing", missingSince });
  });

  it("claims a site on this computer only when a test asks for it", async () => {
    const { claims, store } = world();
    const local = "http://shop.localhost:4567/";
    await expect(claims.start("ana", local)).rejects.toMatchObject({ code: "INVALID_URL" });
    const values: string[] = [];
    const test = new SiteClaims({
      store,
      allowLoopback: true,
      lookupTxt: async () => ({ agreed: values, seen: values }),
      fetchText: async () => ({ status: 404, text: "" }),
      fetchPage: async () => ({ status: 404, text: "" }),
    });
    values.push((await test.start("ana", local)).dns.value);
    expect(await test.verify("ana", local, "dns-txt")).toMatchObject({ domain: "shop.localhost", status: "verified" });
  });

  it("keeps a history without tokens", async () => {
    const { own, store } = world();
    const record = await own("ana");
    const events = await store.list("verification_events");
    expect(events.map(({ data }) => data.result)).toEqual(["VERIFIED"]);
    expect(JSON.stringify(events)).not.toContain(record.value.split("=")[1]);
  });
});
