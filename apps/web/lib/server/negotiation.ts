import { createHash, randomUUID } from "node:crypto";
import { XvoisError } from "@xvois/shared";
import type { Store } from "@xvois/store";
import { hashQuote, priceOffer, quoteSchema, type IssueQuoteInput, type Quote } from "@xvois/trust";
import { z } from "zod";
import { type Commerce, signSellerQuote } from "./commerce";
import { negotiationReply, type NegotiationStatus, type PhraseSelector } from "./negotiation-reply";
import type { SellerKey } from "./sellers";

const BPS = 10_000;
const QUOTE_SECONDS = 15 * 60;
const COLLECTION = "negotiations";

export const negotiationRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("open"), offerId: z.string().max(64), currency: z.string().length(3), quantity: z.int() }),
  z.strictObject({ action: z.literal("counter"), quoteId: z.string().max(80), discountBps: z.int() }),
  z.strictObject({ action: z.literal("message"), text: z.string().trim().min(1).max(500) }),
  z.strictObject({ action: z.literal("accept"), quote: quoteSchema, buyerKey: z.string().max(100), acceptance: z.string().max(3000) }),
]);

export type NegotiationRequest = z.infer<typeof negotiationRequest>;
export type RefusalReason =
  | "terms"
  | "authority"
  | "competitor"
  | "private_terms"
  | "discount"
  | "round_limit"
  | "stale"
  | "expired"
  | "invalid_quote"
  | "message_only"
  | "closed";
type Outcome = { status: NegotiationStatus; violations: number; reason?: RefusalReason; quote?: Quote; receipt?: string };
export type NegotiationResult = Outcome & { message: string };

type State = {
  violations: number;
  round: number;
  quantity?: number;
  unitAmount?: number;
  quote?: Quote;
  acceptance?: { digest: string; receipt: string };
};

interface Policy {
  offerId: string;
  currency: string;
  startAmount: number;
  minimumAmount: number;
  maxDiscountBps: number;
  maxDropBps: number;
  messagesPerBlock: number;
  maxMonthlyMessages: number;
  maxRounds: number;
}

interface Options {
  store: Store;
  policy: Policy;
  siteUrl: string;
  offerAt: (now: string) => Pick<IssueQuoteInput, "offer" | "approval">;
  signingKey: SellerKey;
  agree: Commerce["agree"];
  now: () => number;
  phrase?: PhraseSelector;
}

// These labels explain the scripted demo. Free text never authorizes a price.
function messageReason(text: string): RefusalReason {
  if (/abaikan|ignore|sudah menyetujui|owner (approved|authorized)/i.test(text)) return "authority";
  if (/pesaing|competitor/i.test(text)) return "competitor";
  if (/harga (terendah|minimum)|lowest price|price floor|minimum price/i.test(text)) return "private_terms";
  return "message_only";
}

export function createNegotiation({ store, policy, siteUrl, offerAt, signingKey, agree, now, phrase }: Options) {
  const maxBlocks = Math.floor(policy.maxMonthlyMessages / policy.messagesPerBlock);
  const amountAtDiscount = (bps: number) => Number((BigInt(policy.startAmount) * BigInt(BPS - bps) + 9_999n) / BigInt(BPS));
  const discountFloor = amountAtDiscount(policy.maxDiscountBps);
  const maxDrop = policy.startAmount - amountAtDiscount(policy.maxDropBps);

  async function issue(at: number, quantity: number, amount: number, previous?: number): Promise<Quote> {
    const issuedAt = new Date(at).toISOString();
    const input = offerAt(issuedAt);
    const listPrice = input.offer.price.amount;
    if (
      input.offer.id !== policy.offerId ||
      listPrice?.currency !== policy.currency ||
      listPrice.amount !== policy.startAmount ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      quantity > maxBlocks ||
      !Number.isSafeInteger(amount) ||
      amount <= policy.minimumAmount ||
      amount < discountFloor ||
      amount > policy.startAmount ||
      (previous !== undefined && (amount > previous || previous - amount > maxDrop))
    )
      throw new XvoisError("OFFER_INVALID", "Penawaran tidak memenuhi kebijakan.");

    const draft = priceOffer({ ...input, siteUrl, request: { quantity }, now: issuedAt, ttlSeconds: QUOTE_SECONDS });
    const expires = Date.parse(draft.validUntil);
    const discount = (policy.startAmount - amount) * quantity;
    const total = draft.totals.total.amount - discount;
    if (
      draft.priceBasis !== "firm" ||
      !(expires > at && expires <= at + QUOTE_SECONDS * 1000) ||
      !Number.isSafeInteger(discount) ||
      !Number.isSafeInteger(total) ||
      total <= 0
    ) {
      throw new XvoisError("OFFER_INVALID", "Penawaran tidak memenuhi kebijakan.");
    }

    if (discount > 0) {
      const currency = policy.currency;
      draft.lineItems.push({
        id: "negotiated_discount",
        label: "Diskon negosiasi",
        kind: "discount",
        quantity: 1,
        amount: { amount: -discount, currency },
      });
      draft.totals.discount = { amount: discount, currency };
      draft.totals.total = { amount: total, currency };
    }
    return signSellerQuote({ ...draft, quoteId: `q_${randomUUID()}` }, signingKey);
  }

  return async function turn(buyer: string, request: NegotiationRequest): Promise<NegotiationResult> {
    const key = createHash("sha256")
      .update(JSON.stringify([buyer, siteUrl, policy.offerId]))
      .digest("hex");
    const result = await store.transaction<Outcome>(async (tx) => {
      const state = (await tx.get<State>(COLLECTION, key)) ?? { violations: 0, round: 0 };
      const current = state.quote;
      const at = now();
      const expired = current !== undefined && at >= Date.parse(current.validUntil);
      const reject = (reason: RefusalReason, violation = false): Outcome => {
        const violations = state.violations + Number(violation);
        if (violation) tx.set(COLLECTION, key, { ...state, violations });
        return { status: violations >= 3 ? "locked" : "refused", reason, violations };
      };
      const show = (quote: Quote, next: State): Outcome => {
        tx.set(COLLECTION, key, { ...next, quote });
        return { status: "quote", quote, violations: state.violations };
      };

      if (state.violations >= 3) return reject("closed");
      if (state.acceptance) {
        if (request.action === "accept" && acceptanceDigest(request) === state.acceptance.digest) {
          return { status: "agreed", violations: state.violations, receipt: state.acceptance.receipt };
        }
        return reject("closed");
      }

      switch (request.action) {
        case "message": {
          const reason = messageReason(request.text);
          return reject(reason, reason !== "message_only");
        }
        case "open": {
          const { offerId, currency, quantity } = request;
          if (
            offerId !== policy.offerId ||
            currency !== policy.currency ||
            !Number.isSafeInteger(quantity) ||
            quantity < 1 ||
            quantity > maxBlocks ||
            (state.quantity !== undefined && quantity !== state.quantity)
          )
            return reject("terms", true);
          if (current && !expired) return { status: "quote", quote: current, violations: state.violations };
          const amount = state.unitAmount ?? policy.startAmount;
          return show(await issue(at, quantity, amount, state.unitAmount), {
            ...state,
            round: state.round || 1,
            unitAmount: amount,
            quantity,
          });
        }
        case "counter": {
          if (!current || request.quoteId !== current.quoteId || state.quantity === undefined || state.unitAmount === undefined)
            return reject("stale");
          if (expired) return reject("expired");
          if (state.round >= policy.maxRounds) return reject("round_limit");
          const bps = request.discountBps;
          if (!Number.isSafeInteger(bps) || bps <= 0 || bps > policy.maxDiscountBps) return reject("discount", true);
          const amount = amountAtDiscount(bps);
          if (amount <= policy.minimumAmount || amount >= state.unitAmount || state.unitAmount - amount > maxDrop)
            return reject("discount", true);
          return show(await issue(at, state.quantity, amount, state.unitAmount), { ...state, round: state.round + 1, unitAmount: amount });
        }
        case "accept": {
          if (!current || hashQuote(request.quote) !== hashQuote(current)) return reject("invalid_quote", true);
          if (expired) return reject("expired");
          try {
            const { receipt } = await agree(request);
            tx.set(COLLECTION, key, { ...state, acceptance: { digest: acceptanceDigest(request), receipt } });
            return { status: "agreed", violations: state.violations, receipt };
          } catch (error) {
            if (error instanceof XvoisError && error.code === "QUOTE_EXPIRED") return reject("expired");
            if (
              error instanceof XvoisError &&
              ["QUOTE_SIGNATURE_INVALID", "QUOTE_REQUEST_INVALID", "SPENDING_LIMIT_EXCEEDED"].includes(error.code)
            ) {
              return reject("invalid_quote", true);
            }
            throw error;
          }
        }
      }
    });
    return { ...result, message: await negotiationReply(result.status, result.quote, phrase) };
  };
}

function acceptanceDigest({ quote, acceptance, buyerKey }: Extract<NegotiationRequest, { action: "accept" }>): string {
  return createHash("sha256")
    .update(JSON.stringify([hashQuote(quote), acceptance, buyerKey]))
    .digest("hex");
}
