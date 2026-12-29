import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { FetchLike } from "@xvois/compiler";
import { invokeCapability, loadBundleDirectory } from "@xvois/runtime";
import { createEd25519QuoteSigner, hashQuote, issueQuote, validateQuote, verifyQuote, type DomainVerificationRecord } from "@xvois/trust";
import { approveBundleCapability, readOfferApprovals } from "../src/ownership.js";
import { compileSite } from "../src/pipeline.js";
import { writeArtifactFiles } from "./fixture-utils.js";

const NOW = "2026-12-21T00:00:00.000Z";
const LATER = "2026-12-28T00:00:00.000Z";
const SITE = "https://acmemail.example/";
const fixture = (name: string) => readFileSync(new URL(`../../../fixtures/offers/${name}`, import.meta.url), "utf8");
const ENGLISH = fixture("price-cards.html");
const INDONESIAN = fixture("acmemail-id.html");
const EXCLUDED = /Prices exclude[^<]*/;
const ALL_IN = ENGLISH.replace(EXCLUDED, "Prices include all taxes and fees.");
const DOMAIN: DomainVerificationRecord = { domain: "acmemail.example", method: "well-known", tokenHash: "a".repeat(64), verifiedAt: NOW };

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

/** Compiles the AcmeMail pages into a bundle directory, the way `xvois compile` does. */
async function compile(english: string, indonesian: string | undefined, options: { now?: string; dir?: string } = {}) {
  const pages: Record<string, string | undefined> = {
    [SITE]: `<title>AcmeMail</title><h1>AcmeMail</h1><p>Email for apps.</p><form action="/contact" method="post"><input name="email"></form><a href="/pricing">Pricing</a><a href="/id/pricing">Harga</a>`,
    [`${SITE}pricing`]: english,
    [`${SITE}id/pricing`]: indonesian,
  };
  const fetchImpl: FetchLike = async (url) => ({
    url,
    status: pages[url] ? 200 : 404,
    headers: { get: () => "text/html" },
    text: async () => pages[url] ?? "",
  });
  const dir = options.dir ?? (await mkdtemp(join(tmpdir(), "xvois-offer-approval-")));
  if (!options.dir) dirs.push(dir);
  const offerApprovals = await readOfferApprovals(dir);
  const result = await compileSite(SITE, {
    fetchImpl,
    resolver: async () => ["93.184.216.34"],
    now: options.now ?? NOW,
    ...(offerApprovals ? { offerApprovals } : {}),
  });
  await writeArtifactFiles(dir, result.artifacts);
  return { dir, result };
}

const approve = (dir: string, target = "offer_start", domain = DOMAIN) =>
  approveBundleCapability({ bundleDir: dir, capabilityId: target, owner: "Ada", domainVerification: domain, now: NOW });

async function invoke(dir: string, now = NOW, capabilityId = "quote_offer_start") {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const bundle = await loadBundleDirectory(dir);
  const outcome = await invokeCapability({
    bundle,
    capabilityId,
    args: {},
    grantedScopes: ["site:quote"],
    now: () => now,
    quoteSigner: createEd25519QuoteSigner(privateKey, "acmemail-2026-12"),
  });
  return { bundle, outcome, publicKey };
}

describe("AcmeMail from page to signed quote", () => {
  it("compiles both languages, approves an offer, and issues an Ed25519 quote that verifies", async () => {
    const { dir, result } = await compile(ENGLISH, INDONESIAN);
    expect(result.offers.map((offer) => offer.id)).toEqual([
      "offer_contact_us_for_custom_pricing",
      "offer_grow",
      "offer_scale",
      "offer_start",
    ]);
    expect((await invoke(dir)).outcome.error?.code).toBe("CAPABILITY_NOT_FOUND");

    const approval = await approve(dir);
    expect(approval.offer).toMatchObject({ id: "offer_start", validUntil: "2027-01-20T00:00:00.000Z", quote: { ok: true } });

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const bundle = await loadBundleDirectory(dir);
    const offer = bundle.offers.find((item) => item.id === "offer_start");
    if (!offer) throw new Error("offer_start is missing");
    const quote = await issueQuote(
      { offer, request: {}, siteUrl: SITE, approval: bundle.offerApprovals[0]?.approval, now: LATER },
      createEd25519QuoteSigner(privateKey, "acmemail-2026-12"),
    );
    expect(quote).toMatchObject({
      merchant: { domain: "acmemail.example", verified: true },
      issuer: { keyId: "acmemail-2026-12" },
      totals: { total: { amount: 99000, currency: "IDR" } },
      // The page says tax and payment fees come on top, without an amount.
      priceBasis: "indicative",
    });
    expect(quote.basisReasons).toHaveLength(2);
    expect(verifyQuote(quote, { now: LATER, publicKey, expected: { domain: "acmemail.example", offerId: "offer_start" } }).valid).toBe(
      true,
    );
    expect(validateQuote(quote, { now: LATER, offer, publicKeyOrSecret: publicKey }).reasons).toEqual([]);

    const cheaper = structuredClone(quote);
    cheaper.totals.total.amount = 1;
    expect(verifyQuote(cheaper, { now: LATER, publicKey }).valid).toBe(false);
    expect(hashQuote(cheaper)).not.toBe(hashQuote(quote));
    expect(verifyQuote(quote, { now: LATER, publicKey: generateKeyPairSync("ed25519").publicKey }).valid).toBe(false);
    expect(verifyQuote(quote, { now: "2026-12-28T00:15:00.000Z", publicKey }).valid).toBe(false);
    expect(verifyQuote(quote, { now: LATER, publicKey, expected: { domain: "evil.example" } }).valid).toBe(false);
  });

  it("gives a firm quote through the runtime once the page states all costs", async () => {
    const { dir } = await compile(ALL_IN, undefined);
    await approve(dir, "quote_offer_start");
    const { outcome, publicKey } = await invoke(dir, LATER);
    expect(outcome.quote).toMatchObject({ priceBasis: "firm", basisReasons: [] });
    expect(verifyQuote(outcome.quote, { now: LATER, publicKey }).valid).toBe(true);
  });
});

describe("offer approval in a bundle", () => {
  it("keeps the other offers and approvals of the bundle", async () => {
    const { dir } = await compile(ALL_IN, undefined);
    await approve(dir);
    await approve(dir, "offer_grow");
    const capability = (await loadBundleDirectory(dir)).heldBack.find((item) => item.invocation.kind === "site_action");
    if (!capability) throw new Error("form capability is missing");
    await approve(dir, capability.id);
    const bundle = await loadBundleDirectory(dir);
    expect(bundle.issues).toEqual([]);
    expect(bundle.offers).toHaveLength(4);
    expect(bundle.offerApprovals.map((item) => item.offerId)).toEqual(["offer_start", "offer_grow"]);
    expect((await invoke(dir)).outcome.ok).toBe(true);
    expect((await invoke(dir, NOW, "quote_offer_grow")).outcome.ok).toBe(true);
  });

  it("survives a recompile with the same price and ends when the price changes", async () => {
    const { dir } = await compile(ALL_IN, undefined);
    await approve(dir);
    const same = await compile(ALL_IN, undefined, { dir, now: LATER });
    expect(same.result.droppedApprovals).toEqual([]);
    expect((await invoke(dir, LATER)).outcome.quote?.priceBasis).toBe("firm");

    const changed = await compile(ALL_IN.replace("99.000", "109.000"), undefined, { dir, now: LATER });
    expect(changed.result.droppedApprovals).toMatchObject([{ offerId: "offer_start" }]);
    expect(await readOfferApprovals(dir)).toEqual([]);
    expect((await invoke(dir, LATER)).outcome.error?.code).toBe("CAPABILITY_NOT_FOUND");
  });

  it("stops quoting when the approval expires", async () => {
    const { dir } = await compile(ALL_IN, undefined);
    await approve(dir);
    expect((await invoke(dir, "2027-01-20T00:00:00.000Z")).outcome.error?.code).toBe("OFFER_STALE");
    const later = await compile(ALL_IN, undefined, { dir, now: "2027-01-21T00:00:00.000Z" });
    expect(later.result.droppedApprovals[0]?.reasons.join(" ")).toMatch(/expired/);
  });

  it("does not publish a price that only the seller can set", async () => {
    const { dir } = await compile(ALL_IN, undefined);
    const result = await approve(dir, "offer_contact_us_for_custom_pricing");
    expect(result.offer?.quote.ok).toBe(false);
    expect((await invoke(dir, NOW, "quote_offer_contact_us_for_custom_pricing")).outcome.error?.code).toBe("CAPABILITY_NOT_FOUND");
  });

  it("leaves the bundle untouched when the verified domain is another one", async () => {
    const { dir } = await compile(ALL_IN, undefined);
    const before = await readFile(join(dir, "capabilities.json"), "utf8");
    await expect(approve(dir, "offer_start", { ...DOMAIN, domain: "evil.example" })).rejects.toMatchObject({
      code: "OWNER_APPROVAL_INVALID",
    });
    expect(await readFile(join(dir, "capabilities.json"), "utf8")).toBe(before);
    expect(await readOfferApprovals(dir)).toBeUndefined();
  });
});

describe("offer approval through the command line", () => {
  it("compiles, approves, invokes, and cancels the approval after a price change", async () => {
    const root = await mkdtemp(join(tmpdir(), "xvois-offer-cli-"));
    dirs.push(root);
    const token = "xvois-token-0123456789abcdef";
    let html = ALL_IN;
    const server = createServer((request, response) => {
      const isToken = request.url === "/.well-known/xvois-domain-verification.txt";
      const found = isToken || request.url === "/";
      response.writeHead(found ? 200 : 404, { "content-type": isToken ? "text/plain" : "text/html" });
      response.end(isToken ? `xvois-domain-verification=${token}` : found ? html : "");
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const bundle = join(root, "bundle");
    const record = join(root, "domain.json");
    const env = { ...process.env, DEEPSEEK_API_KEY: "", GOOGLE_AI_STUDIO_API_KEY: "", XVOIS_LLM_API_KEY: "", XVOIS_LLM_PROVIDER: "" };
    const cli = (...args: string[]) =>
      promisify(execFile)(process.execPath, ["--import", "tsx", "apps/cli/src/main.ts", ...args], { windowsHide: true, env });
    const quote = () => cli("invoke", bundle, "quote_offer_start", "--grant", "site:quote");
    try {
      await cli("compile", site, "--out", bundle, "--allow-loopback");
      await cli("verify-domain", site, "--token", token, "--domain-out", record, "--allow-loopback");
      await expect(quote()).rejects.toMatchObject({ stderr: expect.stringContaining("CAPABILITY_NOT_FOUND") });
      const approved = await cli("owner-approve", bundle, "offer_start", "--owner", "Ada", "--domain-record", record, "--valid-days", "7");
      expect(approved.stdout).toContain("Owner approved offer offer_start");
      expect((await quote()).stdout).toMatch(/"priceBasis":"firm"/);

      html = ALL_IN.replace("99.000", "109.000");
      const recompiled = await cli("compile", site, "--out", bundle, "--allow-loopback");
      expect(recompiled.stderr).toContain("the owner approval of offer_start no longer counts");
      await expect(quote()).rejects.toMatchObject({ stderr: expect.stringContaining("CAPABILITY_NOT_FOUND") });
    } finally {
      await new Promise((done) => server.close(done));
    }
  }, 60_000);
});
