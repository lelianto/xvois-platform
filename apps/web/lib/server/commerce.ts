import { createHash, randomUUID } from "node:crypto";
import { moneySchema, type Offer } from "@xvois/compiler";
import { countUse, readBuyLink, type ConfirmPrice, type ResultSource } from "@xvois/onboarding";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import {
  createCompactSigner,
  createEd25519QuoteSigner,
  hashQuote,
  offerFingerprint,
  priceOffer,
  signQuote,
  verifyCompact,
  verifyQuote,
  type Quote,
} from "@xvois/trust";
import { z } from "zod";
import { emailPackCondition } from "../offer-comparison";
import { platformIfReady } from "./platform";
import { type CountResult, countResult } from "./results";
import { getSellers, isLive, type Seller, type SellerDirectory, type SellerKey } from "./sellers";

export interface CommerceOptions {
  sellers: SellerDirectory;
  /** Hears about every signed quote. */
  count?: CountResult;
  /** Looks at the website of a published site before its price is signed. */
  confirmPrice?: ConfirmPrice;
  quoteStore?: Store;
  now?: () => number;
}

export interface Agreement {
  /** The same for a repeated request, so nobody needs to store it to recognize a repeat. */
  agreementId: string;
  /** Compact token signed with the seller key. */
  receipt: string;
}

export interface Commerce {
  listOffers(input: { seller?: string }): Promise<Offer[]>;
  /** `source` says who asked, for the owner's numbers. */
  requestQuote(input: { seller: string; offerId: string; request?: Record<string, unknown> }, source?: ResultSource): Promise<Quote>;
  agree(input: { quote: unknown; buyerKey: string; acceptance: string }): Promise<Agreement>;
}

const namedSeller = z.object({ merchant: z.object({ domain: z.string() }) });
/** Signed by the buyer, limit included, so a changed page cannot raise the limit after the buyer signed it. */
const acceptanceSchema = z.object({ spendingLimit: moneySchema.nullable() });

export function signSellerQuote(draft: Omit<Quote, "signature">, key: SellerKey): Promise<Quote> {
  if (!draft.merchant.verified) throw new XvoisError("OFFER_INVALID", "The owner has not approved the current price of this offer.");
  return signQuote(draft, createEd25519QuoteSigner(key.privateKey, key.keyId));
}

function offerCheckout(seller: Seller, draft: Omit<Quote, "signature">): string | undefined {
  if (draft.priceBasis !== "firm" || draft.lineItems.find(({ kind }) => kind === "item")?.quantity !== 1) return undefined;
  const links = seller.approved().buyLinks?.offers;
  const destination = links && Object.hasOwn(links, draft.offer.id) ? links[draft.offer.id] : undefined;
  if (!destination) return undefined;
  try {
    const target = readBuyLink(destination);
    const { protocol, hostname } = new URL(target);
    if (protocol === "https:" && hostname !== "wa.me" && hostname !== "whatsapp.com" && !hostname.endsWith(".whatsapp.com")) return target;
  } catch {
    // Legacy or invalid links can never become signed checkout destinations.
  }
}

export function createCommerce(options: CommerceOptions): Commerce {
  const now = options.now ?? Date.now;

  async function findSeller(domain: string, fresh = false): Promise<Seller> {
    const seller = await options.sellers.find(domain, fresh ? { fresh: true } : undefined);
    if (!seller) throw new XvoisError("NOT_FOUND", "XVOIS has no seller with this domain.");
    return seller;
  }

  /** Never falls back to another key: a quote is only worth something under the seller's own. */
  function keyOf(seller: Seller): SellerKey {
    if (!seller.key) throw new XvoisError("CONFIG_ERROR", `The quote signing key of ${seller.domain} is not set.`);
    return seller.key;
  }

  /** While the proof of the domain is gone, somebody else may control it, so nothing is promised in its name. */
  function requireProof(seller: Seller): void {
    if (seller.quotesPaused)
      throw new XvoisError("OFFER_INVALID", `Quotes of ${seller.domain} are paused until its owner proves the domain again.`);
  }

  return {
    async listOffers({ seller }) {
      const sellers = seller === undefined ? await options.sellers.live() : [await findSeller(seller)].filter(isLive);
      return sellers.flatMap(({ bundle }) =>
        bundle.offers.filter((offer) => offer.status !== "disabled" && Date.parse(offer.validUntil) > now()),
      );
    },

    async requestQuote({ seller: domain, offerId, request }, source = "agent") {
      const seller = await findSeller(domain, true);
      requireProof(seller);
      const offer = seller.bundle.offers.find((item) => item.id === offerId);
      if (!offer) throw new XvoisError("NOT_FOUND", `${seller.name} has no offer with this id.`);
      const approval = seller.bundle.offerApprovals.find((item) => item.offerId === offerId)?.approval;
      const key = keyOf(seller);
      const pack = seller.approved().comparison?.[offerId];
      const draft = priceOffer({
        offer,
        request: request ?? {},
        siteUrl: seller.siteUrl,
        approval,
        now: new Date(now()).toISOString(),
        ...(pack ? { conditions: [emailPackCondition(pack.emailsPerPack)] } : {}),
      });
      if (options.quoteStore) {
        const message = "Too many quote requests. Try again shortly.";
        await countUse(options.quoteStore, now(), [
          { key: `quote:seller:${seller.domain}`, max: 60, windowMs: 60_000, message },
          { key: "quote:all", max: 600, windowMs: 60_000, message },
        ]);
      }
      let current = seller;
      if (seller.siteId && options.confirmPrice) {
        await options.confirmPrice({ siteId: seller.siteId, offerId, fingerprint: draft.offer.fingerprint });
        current = await findSeller(domain, true);
        requireProof(current);
        if (
          current.siteId !== seller.siteId ||
          current.key?.keyId !== key.keyId ||
          !current.approved().offers.some((item) => item.id === offerId && offerFingerprint(item) === draft.offer.fingerprint)
        ) {
          throw new XvoisError("OFFER_INVALID", "The seller changed this offer. Request a new quote.");
        }
      }
      const checkoutUrl = offerCheckout(current, draft);
      const quote = await signSellerQuote({ ...draft, quoteId: `q_${randomUUID()}`, ...(checkoutUrl ? { checkoutUrl } : {}) }, key);
      if (seller.siteId) await options.count?.(seller.siteId, source, ["quotes"]);
      return quote;
    },

    async agree({ quote: input, buyerKey, acceptance }) {
      const named = namedSeller.safeParse(input);
      if (!named.success) throw new XvoisError("QUOTE_SIGNATURE_INVALID", "This is not a quote.");
      // The name only picks which key to check with. A false name fails the signature check below.
      const seller = await findSeller(named.data.merchant.domain, true);
      requireProof(seller);
      const key = keyOf(seller);
      const signer = createCompactSigner(key.privateKey, key.keyId);
      const checked = verifyQuote(input, {
        now: new Date(now()),
        publicKey: signer.publicKey,
        expected: { domain: seller.domain },
      });
      const { quote } = checked;
      if (!checked.valid || !quote) {
        const code = checked.reasons.includes("Quote has expired.") ? "QUOTE_EXPIRED" : "QUOTE_SIGNATURE_INVALID";
        throw new XvoisError(code, checked.reasons.join(" "));
      }

      if (
        (seller.hostedQuoteKey || quote.checkoutUrl) &&
        !seller.approved().offers.some((offer) => offer.id === quote.offer.id && offerFingerprint(offer) === quote.offer.fingerprint)
      ) {
        throw new XvoisError("OFFER_INVALID", "The seller no longer approves this price. Request a new quote.");
      }
      if (quote.checkoutUrl && quote.checkoutUrl !== offerCheckout(seller, quote)) {
        throw new XvoisError("OFFER_INVALID", "The seller changed the checkout destination. Request a new quote.");
      }
      const quoteHash = hashQuote(quote);
      const signed = verifyCompact(acceptance, buyerKey);
      if (
        !signed.valid ||
        signed.payload.typ !== "xvois-quote-acceptance" ||
        signed.payload.quoteHash !== quoteHash ||
        signed.payload.buyerKey !== buyerKey
      ) {
        throw new XvoisError("QUOTE_REQUEST_INVALID", "The buyer's signature does not belong to this quote.");
      }
      const terms = acceptanceSchema.safeParse(signed.payload);
      if (!terms.success) throw new XvoisError("VALIDATION_FAILED", "The signed spending limit must be an amount or null.");
      const { spendingLimit } = terms.data;
      const { total } = quote.totals;
      if (spendingLimit && (spendingLimit.currency !== total.currency || total.amount > spendingLimit.amount)) {
        throw new XvoisError("SPENDING_LIMIT_EXCEEDED", "This price is above the buyer's spending limit.");
      }

      const agreementId = createHash("sha256").update(`${quoteHash}:${buyerKey}`, "utf8").digest("hex");
      const receipt = signer.signSync({
        typ: "xvois-quote-receipt",
        keyId: signer.keyId,
        agreementId,
        seller: seller.domain,
        quoteId: quote.quoteId,
        quoteHash,
        offerId: quote.offer.id,
        buyerKey,
        spendingLimit,
        total,
        priceBasis: quote.priceBasis,
        agreedAt: new Date(now()).toISOString(),
        order: false,
        payment: "none",
      });
      return { agreementId, receipt };
    },
  };
}

/** A price from the store is only signed with the platform there, so the check is never left out. */
export const confirmPrice: ConfirmPrice = async (price) => platformIfReady()?.siteTools.confirmPrice(price);

let shared: Commerce | undefined;

export function getCommerce(): Commerce {
  shared ??= createCommerce({ sellers: getSellers(), count: countResult, confirmPrice, quoteStore: platformIfReady()?.store });
  return shared;
}
