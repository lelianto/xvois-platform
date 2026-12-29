import { createCompactSigner, hashQuote, issueQuote, createEd25519QuoteSigner, verifyCompact, type Quote } from "@xvois/trust";
import { beforeAll, describe, expect, it } from "vitest";
import { acceptQuote, checkQuote, checkReceipt, formatCountdown, formatMoney, readSellerKey } from "../lib/quote-check.js";
import { createTestKey, keyFile, TEST_KEY_ID } from "./seller-fixture.js";
import { readFile } from "node:fs/promises";
import type { Offer } from "@xvois/compiler";

const NOW = Date.parse("2026-12-23T08:00:00.000Z");
const key = createTestKey();
let quote: Quote;
const sign = async (privateKey: string, siteUrl = "https://acmemail.example/") => {
  const offers = JSON.parse(await readFile("fixtures/sellers/acmemail.example/offers.json", "utf8")) as Offer[];
  const found = offers.find((item) => item.id === "offer_start") as Offer;
  const offer = {
    ...found,
    validUntil: new Date(NOW + 86_400_000).toISOString(),
    source: { ...found.source, url: siteUrl },
  };
  return issueQuote({ offer, request: {}, siteUrl, now: new Date(NOW).toISOString() }, createEd25519QuoteSigner(privateKey, TEST_KEY_ID));
};
const serve = (body: unknown, status = 200) => {
  const urls: string[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    urls.push(`${url} ${init.credentials} ${init.redirect}`);
    return Response.json(body, { status });
  }) as unknown as typeof fetch;
  return { urls, fetchImpl };
};
const EXPECTED = { domain: "acmemail.example", offerId: "offer_start" };
const check = (value: unknown, change: Partial<Parameters<typeof checkQuote>[1]> = {}) =>
  checkQuote(value as Quote, { publicKey: key.publicKey, now: NOW, expected: EXPECTED, ...change });

beforeAll(async () => {
  quote = await sign(key.privateKey);
});

describe("the seller key", () => {
  it("comes from the seller's own domain, without cookies or redirects", async () => {
    const { urls, fetchImpl } = serve(keyFile(key.publicKey));
    expect(await readSellerKey("acmemail.example", TEST_KEY_ID, { fetchImpl })).toBe(key.publicKey);
    expect(urls).toEqual(["https://acmemail.example/.well-known/xvois-keys.json omit error"]);
  });

  it("uses the platform key only with seller delegation", async () => {
    const hosted = serve({ ...keyFile(key.publicKey), verification: "xvois" });
    expect(await readSellerKey("acmemail.example", TEST_KEY_ID, { ...hosted, mode: "xvois" })).toBe(key.publicKey);
    expect(hosted.urls).toEqual(["/agents/acmemail.example/keys.json omit error"]);
    await expect(readSellerKey("acmemail.example", TEST_KEY_ID, { ...serve(keyFile(key.publicKey)), mode: "xvois" })).rejects.toMatchObject(
      {
        code: "SELLER_KEY_REFUSED",
      },
    );
  });

  it.each([
    ["a withdrawn key", keyFile(key.publicKey, { status: "revoked" }), "SELLER_KEY_REFUSED"],
    ["a key for something else", keyFile(key.publicKey, { use: ["receipt"] }), "SELLER_KEY_REFUSED"],
    ["another key id", keyFile(key.publicKey, { keyId: "other" }), "SELLER_KEY_REFUSED"],
    ["another algorithm", keyFile(key.publicKey, { alg: "hmac-sha256" }), "SELLER_KEY_REFUSED"],
    ["a file about another domain", { ...keyFile(key.publicKey), domain: "evil.example" }, "SELLER_KEY_REFUSED"],
    ["a file without keys", {}, "SELLER_KEY_REFUSED"],
  ])("refuses %s", async (_name, file, code) => {
    await expect(readSellerKey("acmemail.example", TEST_KEY_ID, serve(file))).rejects.toMatchObject({ code });
  });

  it("says when the seller publishes no key, instead of using another one", async () => {
    await expect(readSellerKey("acmemail.example", TEST_KEY_ID, serve({}, 404))).rejects.toMatchObject({ code: "SELLER_KEY_UNAVAILABLE" });
  });
});

describe("checking a quote in the browser", () => {
  it("accepts the seller's quote until it expires", async () => {
    expect(await check(quote)).toEqual({ status: "verified" });
    expect((await check(quote, { now: Date.parse(quote.validUntil) })).status).toBe("expired");
  });

  it("refuses every kind of forgery", async () => {
    const changed = (change: (value: Quote) => void) => {
      const copy = structuredClone(quote);
      change(copy);
      return check(copy).then((result) => result.status);
    };
    expect(
      await changed((value) => {
        value.totals.total.amount += 1;
      }),
    ).toBe("invalid");
    expect(
      await changed((value) => {
        value.offer.id = "offer_grow";
      }),
    ).toBe("invalid");
    expect(
      await changed((value) => {
        value.validUntil = new Date(NOW + 9e8).toISOString();
      }),
    ).toBe("invalid");
    expect(
      await changed((value) => {
        value.signature.alg = "hmac-sha256";
      }),
    ).toBe("invalid");
    expect(
      await changed((value) => {
        value.signature.value = "%%%";
      }),
    ).toBe("invalid");
    expect((await check(await sign(createTestKey().privateKey))).status).toBe("invalid");
    expect((await check(await sign(key.privateKey, "https://evil.example/"))).status).toBe("invalid");
    expect((await check(quote, { expected: { ...EXPECTED, offerId: "offer_grow" } })).status).toBe("invalid");
    expect((await check(null)).status).toBe("invalid");
  });

  it("never says verified when the browser has no Ed25519", async () => {
    const subtle = {
      importKey: () => Promise.reject(new DOMException("Unrecognized name.", "NotSupportedError")),
    } as unknown as SubtleCrypto;
    expect((await check(quote, { subtle })).status).toBe("unsupported");
    expect((await check(quote, { subtle: null })).status).toBe("unsupported");
  });
});

describe("agreeing to a quote", () => {
  it("signs the quote hash and the limit with a new key, in the format the server reads", async () => {
    const limit = { amount: 500_000, currency: "IDR" };
    const accepted = await acceptQuote(quote, limit);
    expect(verifyCompact(accepted.acceptance, accepted.buyerKey)).toMatchObject({
      valid: true,
      payload: { typ: "xvois-quote-acceptance", quoteHash: hashQuote(quote), buyerKey: accepted.buyerKey, spendingLimit: limit },
    });
    expect((await acceptQuote(quote, null)).buyerKey).not.toBe(accepted.buyerKey);
  });

  it("accepts only a receipt from the seller for this quote and this buyer", async () => {
    const { buyerKey } = await acceptQuote(quote, null);
    const payload = { typ: "xvois-quote-receipt", quoteHash: hashQuote(quote), buyerKey };
    const seller = createCompactSigner(key.privateKey, TEST_KEY_ID);
    const read = (token: unknown) => checkReceipt(token, { quote, buyerKey, publicKey: key.publicKey });
    expect(await read(seller.signSync(payload))).toBe(true);
    expect(await read(seller.signSync({ ...payload, quoteHash: "0".repeat(64) }))).toBe(false);
    expect(await read(seller.signSync({ ...payload, buyerKey: "x" }))).toBe(false);
    expect(await read(seller.signSync({ ...payload, typ: "xvois-quote-acceptance" }))).toBe(false);
    expect(await read(createCompactSigner(createTestKey().privateKey).signSync(payload))).toBe(false);
    expect(await read("a.b.c")).toBe(false);
  });
});

describe("text", () => {
  it("shows amounts in their own currency", () => {
    expect(formatMoney({ amount: 99_000, currency: "IDR" })).toBe("Rp99.000");
    expect(formatMoney({ amount: 1_999, currency: "USD" })).toBe("USD 19.99");
    expect(formatMoney({ amount: 1_500, currency: "KWD" })).toBe("KWD 1.500");
  });

  it("counts down in minutes and seconds", () => {
    expect(formatCountdown(61_000)).toBe("01:01");
    expect(formatCountdown(-5)).toBe("00:00");
  });
});
