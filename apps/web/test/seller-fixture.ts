import { generateKeyPairSync } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Offer } from "@xvois/compiler";
import { createOfferApproval } from "@xvois/trust";

const SOURCE = resolve(process.cwd(), "fixtures/sellers/acmemail.example");
const DAY_MS = 86_400_000;
export const TEST_KEY_ID = "test-key";

export function createTestKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64url"),
  };
}

/** The first example seller, with prices in rupiah. */
export const SELLER = "acmemail.example";
/** A second seller, with prices in dollars. */
export const OTHER_SELLER = "harbor-mail.com";
export const LONG_OFFER_TITLE = "Workspace".repeat(18);

/** Makes the folder of `OTHER_SELLER` in `root`, from the AcmeMail data. */
export async function writeOtherSeller(root: string, now: number): Promise<void> {
  const dir = join(root, OTHER_SELLER);
  await mkdir(dir, { recursive: true });
  await writeSellerFixture(
    dir,
    now,
    (offer) => {
      const price = offer.price.priceType === "fixed" ? { ...offer.price, amount: { amount: 1_999, currency: "USD" } } : offer.price;
      return offer.id === "offer_scale"
        ? { ...offer, title: LONG_OFFER_TITLE, price: { ...price, tax: { treatment: "excluded", ratePercent: 10 } } }
        : { ...offer, price };
    },
    OTHER_SELLER,
  );
}

export function keyFile(publicKey: string, change: Record<string, unknown> = {}) {
  return {
    version: 1,
    domain: SELLER,
    keys: [{ keyId: TEST_KEY_ID, alg: "ed25519", publicKey, use: ["quote", "receipt"], status: "active", ...change }],
  };
}

/** Copies the AcmeMail data to `dir` with dates that are valid at `now`, and approves its fixed prices. */
export async function writeSellerFixture(dir: string, now: number, change?: (offer: Offer) => Offer, domain = SELLER): Promise<void> {
  await cp(SOURCE, dir, { recursive: true });
  const rename = (text: string) => text.replaceAll(SELLER, domain).replaceAll("AcmeMail", domain === SELLER ? "AcmeMail" : "Harbor Mail");
  const manifest = join(dir, "agent-manifest.json");
  await writeFile(manifest, rename(await readFile(manifest, "utf8")), "utf8");
  const at = new Date(now).toISOString();
  const offers = (JSON.parse(rename(await readFile(join(SOURCE, "offers.json"), "utf8"))) as Offer[]).map((offer) => {
    const dated: Offer = { ...offer, status: "verified", observedAt: at, validUntil: new Date(now + 30 * DAY_MS).toISOString() };
    return change ? change(dated) : dated;
  });
  const approvals = offers
    .filter((offer) => offer.price.priceType === "fixed")
    .map((offer) => ({
      offerId: offer.id,
      approval: createOfferApproval({
        offer,
        siteUrl: `https://${domain}/`,
        owner: "Test owner",
        domainVerification: { domain, method: "well-known", tokenHash: "a".repeat(64), verifiedAt: at },
        now: at,
        expiresAt: new Date(now + 30 * DAY_MS).toISOString(),
      }),
    }));
  await writeFile(join(dir, "offers.json"), JSON.stringify(offers), "utf8");
  await writeFile(join(dir, "offer-approvals.json"), JSON.stringify(approvals), "utf8");
}
