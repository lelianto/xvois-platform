import { canonicalStringify, type Quote, quoteSchema, verifyQuote } from "@xvois/trust";

export interface QuoteCapture {
  quote: unknown;
  /** Use the authoritative key captured independently at the time of the quote. */
  publicKey: string;
}

function verifiedCapture({ quote, publicKey }: QuoteCapture): Quote | undefined {
  const envelope = quoteSchema.safeParse(quote);
  if (!envelope.success || !/^[\w-]{43}$/.test(publicKey)) return undefined;
  return verifyQuote(quote, { publicKey, now: envelope.data.issuedAt }).quote;
}

function contractOf(quote: Quote) {
  return {
    seller: quote.merchant.domain,
    sellerVerified: quote.merchant.verified,
    offer: quote.offer.id,
    request: quote.request.hash,
    priceBasis: quote.priceBasis,
    checkoutUrl: quote.checkoutUrl,
    basisReasons: [...quote.basisReasons].sort(),
    totals: quote.totals,
    lineItems: quote.lineItems.map(({ id: _id, ...line }) => line),
    terms: quote.terms,
    conditions: quote.conditions,
    validForMs: Date.parse(quote.validUntil) - Date.parse(quote.issuedAt),
  };
}

/** Compare business terms from authenticated captures across releases. */
export function compareQuoteContract(baseline: QuoteCapture, candidate: QuoteCapture) {
  const before = verifiedCapture(baseline);
  const after = verifiedCapture(candidate);
  if (!before || !after) return { status: "unverified" as const, differences: [] };
  const a = contractOf(before);
  const b = contractOf(after);
  const differences = (Object.keys(a) as Array<keyof typeof a>).filter((key) => canonicalStringify(a[key]) !== canonicalStringify(b[key]));
  return { status: differences.length ? ("changed" as const) : ("match" as const), differences };
}
