import { afterEach, describe, expect, it, vi } from "vitest";
import { compareContent, isCurrency, parseAmount } from "../components/sites/content.js";
import { askAgent, createPreview, getSite, plainText, readAddress, webAddress } from "../lib/sites-client.js";
import { fakeApi, offer, page, refusal, site } from "./components/sites-fixture.js";

afterEach(() => vi.unstubAllGlobals());

describe("the site calls", () => {
  it("sends the plan's form and returns the answer", async () => {
    const api = fakeApi({ "POST /api/sites/previews": { id: "p1" } });
    expect(await createPreview("https://a.example/")).toEqual({ id: "p1" });
    expect(api.calls[0]?.body).toEqual({ url: "https://a.example/" });
    expect(new Headers(api.calls[0]?.init.headers).get("content-type")).toBe("application/json");
  });

  it("keeps the code, the message and the problem of a refusal", async () => {
    fakeApi({ "GET /api/sites/a.example": refusal(422, "DOMAIN_VERIFICATION_FAILED", "Not yet.", "DNS_NOT_FOUND") });
    await expect(getSite("a.example")).rejects.toMatchObject({
      code: "DOMAIN_VERIFICATION_FAILED",
      message: "Not yet.",
      problem: "DNS_NOT_FOUND",
    });
  });

  it("gives a plain message when the server sends no JSON or cannot be reached", async () => {
    fakeApi({ "GET /api/sites/a.example": new Response("<html>", { status: 502 }) });
    await expect(getSite("a.example")).rejects.toMatchObject({ code: "UNREACHABLE" });
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("failed")));
    await expect(getSite("a.example")).rejects.toMatchObject({ code: "UNREACHABLE" });
  });

  it("asks a live agent over A2A and reads text, answered and sources", async () => {
    const parts = [{ text: "USD 80" }, { data: { answered: true, sources: ["https://a.example/", 5] } }];
    const api = fakeApi({ "POST /agents/a.example/a2a": { jsonrpc: "2.0", id: 1, result: { message: { parts } } } });
    expect(await askAgent("a.example", "Price?")).toEqual({ text: "USD 80", answered: true, sources: ["https://a.example/"] });
    expect(new Headers(api.calls[0]?.init.headers).get("a2a-version")).toBe("1.0");
    expect(api.calls[0]?.body).toMatchObject({
      method: "SendMessage",
      params: { message: { role: "ROLE_USER", parts: [{ text: "Price?" }] } },
    });
  });

  it("does not show the text of a protocol error to people", async () => {
    fakeApi({ "POST /agents/a.example/a2a": { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error." } } });
    await expect(askAgent("a.example", "Price?")).rejects.toThrow("could not answer this");
    fakeApi({ "POST /agents/a.example/a2a": refusal(404, "NOT_FOUND", "XVOIS has no live agent for this domain.") });
    await expect(askAgent("a.example", "Price?")).rejects.toThrow("no live agent");
  });
});

describe("addresses and text", () => {
  it("accepts a bare domain and refuses what is not a website", () => {
    expect(readAddress(" yourshop.com ")).toEqual({ url: "https://yourshop.com/" });
    expect(readAddress("http://shop.example/a")).toEqual({ url: "http://shop.example/a" });
    for (const wrong of ["", "yourshop", "two words.com", "ftp://a.example", "javascript:alert(1)", "https://me:pw@a.example", "a@"]) {
      expect(readAddress(wrong), wrong).toHaveProperty("error");
    }
  });

  it("links only web addresses and shows look-alike hosts as xn--", () => {
    expect(webAddress("javascript:alert(1)")).toBeUndefined();
    expect(webAddress("data:text/html,x")).toBeUndefined();
    expect(webAddress("https://аpple.example/")).toMatch(/^https:\/\/xn--/);
  });

  it("removes characters that hide text or turn its direction", () => {
    expect(plainText("a\u202eb\u200b\u0007c\nd")).toBe("abc\nd");
  });
});

describe("amounts that the owner types", () => {
  it.each([
    ["19", "USD", 1900],
    ["19.5", "USD", 1950],
    ["19,00", "USD", 1900],
    ["1,250.00", "USD", 125_000],
    ["1.250,00", "EUR", 125_000],
    ["1,250,000", "USD", 125_000_000],
    ["99.000", "IDR", 99_000],
    ["1.500.000", "IDR", 1_500_000],
    ["99000", "IDR", 99_000],
    ["1.250", "KWD", 1250],
  ])("reads %s %s", (text, currency, amount) => expect(parseAmount(text, currency)).toBe(amount));

  it.each([
    ["1.250", "USD"],
    ["1,250", "USD"],
    ["19.999", "USD"],
    ["99.5", "IDR"],
    ["0", "USD"],
    ["-5", "USD"],
    ["1e3", "USD"],
    ["", "USD"],
    ["1,25.000", "USD"],
  ])("refuses %s %s instead of guessing", (text, currency) => expect(parseAmount(text, currency)).toBeUndefined());
});

it("knows real currencies only", () => {
  expect([isCurrency("IDR"), isCurrency("ABC"), isCurrency("usd")]).toEqual([true, false, false]);
});

it("compares two readings of a website", () => {
  const before = site({ pages: [page(), page({ url: "https://a.example/old", title: "Old" })], offers: [offer()] });
  const after = site({ pages: [page()], offers: [offer({ fingerprint: "offer-2" }), offer({ id: "new" })] });
  const { changed, added, removed } = compareContent(before, after);
  expect([...changed.keys()]).toEqual(["offer sea"]);
  expect([...added]).toEqual(["offer new"]);
  expect(removed).toEqual(["Old"]);
});
