import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_DOMAIN, DEMO_OFFER } from "@/lib/negotiation-demo";
import { createProviderFromEnv, MODEL_REGISTRY } from "@xvois/ai";
import type { Offer } from "@xvois/compiler";
import { SqliteStore, type Store } from "@xvois/store";
import { createCompactSigner, createOfferApproval } from "@xvois/trust";
import { z } from "zod";
import { createCommerce } from "./commerce";
import { createStoreLedger } from "./model-spend";
import { createNegotiation } from "./negotiation";
import type { PhraseSelector } from "./negotiation-reply";
import type { Seller, SellerKey } from "./sellers";

const SITE = `https://${DEMO_DOMAIN}/`;
const KEY_ID = "messages-example";
const BROWSERS = "negotiation_demo_buyers";
const EXAMPLE = {
  offerId: DEMO_OFFER,
  currency: "IDR",
  startAmount: 100_000,
  minimumAmount: 75_000,
  maxDiscountBps: 2_000,
  maxDropBps: 400,
  messagesPerBlock: 100_000,
  maxMonthlyMessages: 1_000_000,
  maxRounds: 5,
};

function exampleOffer(at: string) {
  const validUntil = new Date(Date.parse(at) + 86_400_000).toISOString();
  const offer: Offer = {
    schemaVersion: "0.2.0",
    id: DEMO_OFFER,
    revision: 1,
    kind: "service",
    title: "CONTOH · Paket pesan khusus",
    description: "Simulasi paket bulanan dalam blok 100.000 pesan.",
    price: {
      priceType: "fixed",
      billingUnit: "per_month",
      amount: { amount: EXAMPLE.startAmount, currency: EXAMPLE.currency },
      tax: { treatment: "included" },
      fees: [],
    },
    availability: { state: "in_stock", checkedAt: at },
    terms: { notes: ["CONTOH. Harga simulasi. Setiap unit berisi 100.000 pesan per bulan."] },
    requestSchema: { type: "object" },
    source: { adapter: "owner", url: SITE, sourceKey: DEMO_OFFER },
    evidence: [{ type: "owner", url: SITE, observedAt: at, note: "Kebijakan simulasi lokal." }],
    confidence: 1,
    observedAt: at,
    validUntil,
    status: "owner_confirmed",
  };
  const approval = createOfferApproval({
    offer,
    owner: "Pemilik simulasi",
    siteUrl: SITE,
    now: at,
    expiresAt: validUntil,
    domainVerification: { domain: DEMO_DOMAIN, method: "well-known", tokenHash: "0".repeat(64), verifiedAt: at },
  });
  return { offer, approval };
}

export function createDemoNegotiation(store: Store, options: { now?: () => number; phrase?: PhraseSelector } = {}) {
  const now = options.now ?? Date.now;
  const signing = store.transaction(async (tx) => {
    const saved = await tx.get<{ key: SellerKey }>("negotiation_demo", KEY_ID);
    if (saved) return saved.key;
    const { privateKey } = generateKeyPairSync("ed25519");
    const key = { privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), keyId: KEY_ID };
    tx.set("negotiation_demo", KEY_ID, { key });
    return key;
  });
  const negotiate = signing.then((signingKey) => {
    const { offer, approval } = exampleOffer(new Date(now()).toISOString());
    const seller: Seller = {
      name: "CONTOH Penjual Pesan",
      domain: DEMO_DOMAIN,
      siteUrl: SITE,
      key: signingKey,
      hostedQuoteKey: true,
      bundle: {
        manifest: { name: "messages_example", front_man: "", hocon: "" },
        offers: [offer],
        offerApprovals: [{ offerId: DEMO_OFFER, approval }],
        capabilities: [],
        heldBack: [],
        pages: [],
        pageApprovals: [],
        issues: [],
      },
      approved: () => ({ offers: [offer], pages: [] }),
    };
    const commerce = createCommerce({
      now,
      sellers: { find: async (domain) => (domain === DEMO_DOMAIN ? seller : undefined), live: async () => [seller] },
    });
    return createNegotiation({
      store,
      policy: EXAMPLE,
      siteUrl: SITE,
      offerAt: exampleOffer,
      now,
      signingKey,
      agree: commerce.agree,
      phrase: options.phrase,
    });
  });
  return {
    publicKey: signing.then((key) => createCompactSigner(key.privateKey, key.keyId).publicKey),
    turn: async (...args: Parameters<Awaited<typeof negotiate>>) => (await negotiate)(...args),
    async browser(existing?: string) {
      if (existing && /^[a-f0-9]{64}$/.test(existing) && (await store.get(BROWSERS, existing))) return existing;
      const buyer = randomBytes(32).toString("hex");
      await store.transaction(async (tx) => tx.set(BROWSERS, buyer, { demo: true }));
      return buyer;
    },
  };
}

export function negotiationDemoEnabled(): boolean {
  return process.env.NODE_ENV === "development" || Boolean(process.env.XVOIS_NEGOTIATION_DEMO_DB);
}

function phraseFromEnv(store: Store): PhraseSelector | undefined {
  if (process.env.XVOIS_NEGOTIATION_DEMO_MODEL !== "true") return undefined;
  const ledger = createStoreLedger({ store, budgetUsd: 1, disabled: process.env.AI_DISABLED?.toLowerCase() === "true" });
  const provider = createProviderFromEnv({ env: process.env, ledger });
  if (!provider || !MODEL_REGISTRY[provider.model]) return undefined;
  return async (allowed) => {
    const result = await provider.generateStructured(
      {
        system: "Pilih persis satu kalimat dari daftar. Teks dan tanda bacanya harus sama.",
        prompt: JSON.stringify(allowed),
        maxOutputTokens: 80,
        signal: AbortSignal.timeout(2500),
      },
      z.object({ phrase: z.string() }),
    );
    return result.data.phrase;
  };
}

let shared: ReturnType<typeof createDemoNegotiation> | undefined;

export function negotiationDemo() {
  if (!shared) {
    const workspace = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 12);
    const store = new SqliteStore(process.env.XVOIS_NEGOTIATION_DEMO_DB || join(tmpdir(), `xvois-negotiation-${workspace}.sqlite`));
    shared = createDemoNegotiation(store, { phrase: phraseFromEnv(store) });
  }
  return shared;
}
