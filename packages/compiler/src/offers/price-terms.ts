import { mergeTax, takeTaxWording } from "./price-text.js";
import type { OfferFee, OfferTax } from "./schema.js";

/** Tax and fee statements that apply to every price they stand next to. */
export interface PriceTerms {
  tax: OfferTax;
  fees: OfferFee[];
}

export const NO_TERMS: PriceTerms = { tax: { treatment: "unknown" }, fees: [] };

const SUBJECT = String.raw`(?:prices?|pricing|rates|amounts|totals?|tariffs|plans|packages|fees|harga(?:nya)?|tarif|paket|biaya)`;
const EXCLUDES = String.raw`(?:excludes?|excluding|(?:is|are)\s+(?:shown\s+)?(?:exclusive\s+of|before|excluding)|(?:do|does)\s+not\s+include|(?:don't|doesn't|not)\s+includ(?:e|ing)|(?:belum|tidak)\s+termasuk|di\s*luar)`;
const INCLUDES = String.raw`(?:includes?|including|(?:is|are)\s+inclusive\s+of|(?:sudah\s+)?termasuk)`;
const TAX = String.raw`(?:vat|gst|hst|sst|ppn|pajak|tax(?:es)?)(?![a-z])`;
/** "tax reports" and "tax advice" are products, not a tax on the price. */
const TAX_AS_COST = new RegExp(
  String.raw`(?<![a-z])${TAX}(?=\s*(?:$|[.,;()&/+\d%*]|(?:and|or|at|of|in|is|are|will|plus|where|which|as|yang|dan|atau|serta|sebesar)(?![a-z])))`,
  "i",
);

const SUBJECT_EXCLUDES = new RegExp(String.raw`(?<![a-z])${SUBJECT}(?![a-z])[^.]{0,60}?(?<![a-z])${EXCLUDES}(?![a-z])(.*)$`, "i");
const SUBJECT_INCLUDES = new RegExp(String.raw`(?<![a-z])${SUBJECT}(?![a-z])[^.]{0,60}?(?<![a-z])${INCLUDES}(?![a-z])(.*)$`, "i");
const LEADING_EXCLUDES = new RegExp(String.raw`^[\s*(]*(?:excl\.?|plus|exclusive\s+of|${EXCLUDES})(?![a-z])(.*)$`, "i");
const COSTS_ADDED = new RegExp(
  String.raw`(?:not\s+included|excluded|extra|(?:will\s+be|are|is)\s+(?:added|charged)|(?:belum|tidak)\s+termasuk|ditambahkan|dikenakan)(?![a-z])`,
  "i",
);
const COSTS_INCLUDED = /(?:(?:are|is)\s+(?:already\s+)?included|sudah\s+termasuk)(?![a-z])/i;
/** A promise with a condition or a negation may not hold for this buyer. */
const DOUBTFUL =
  /n't|(?<![a-z])(?:not|never|no|without|belum|tidak|bukan|tanpa|if|unless|except|some|may|might|only|customers?|jika|kecuali|beberapa|tertentu|hanya|untuk|for)(?![a-z])/i;

const FEE_PHRASE =
  /(?<![a-z])(?:(?:payment|transaction|processing|provider|gateway|bank|card|service|booking|admin|administration|delivery|shipping|cleaning|resort|platform|handling)\s+)*(?:fees?|charges?)(?![a-z])|(?<![a-z])biaya(?:\s+(?:penyedia|pembayaran|payment|gateway|layanan|transaksi|admin|administrasi|pengiriman|kirim|penanganan|bank))*(?![a-z])|(?<![a-z])(?:shipping|delivery|ongkir|ongkos\s+kirim)(?![a-z])/gi;
const FEE_KINDS: Array<[RegExp, string]> = [
  [/payment|transaction|processing|provider|gateway|bank|card|penyedia|pembayaran|transaksi/i, "payment_provider"],
  [/shipping|delivery|ongkir|ongkos|pengiriman|kirim/i, "shipping"],
  [/service|layanan/i, "service"],
  [/admin/i, "admin"],
  [/booking/i, "booking"],
  [/cleaning/i, "cleaning"],
];

/** Records that a fee exists. Its amount stays empty because the sentence is about the page, not one price. */
function feesIn(text: string, paidBy: OfferFee["paidBy"]): OfferFee[] {
  const fees: OfferFee[] = [];
  for (const [phrase] of text.matchAll(FEE_PHRASE)) {
    const label = phrase.replace(/\s+/g, " ").trim().toLowerCase();
    const kind = FEE_KINDS.find(([pattern]) => pattern.test(label))?.[1] ?? "other";
    if (!fees.some((fee) => fee.kind === kind)) fees.push({ kind, label: label.charAt(0).toUpperCase() + label.slice(1), paidBy });
  }
  return fees;
}

function rateIn(text: string): number | undefined {
  const rates = [...text.matchAll(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/g)];
  return rates.length === 1 ? Number((rates[0]?.[1] ?? "").replace(",", ".")) : undefined;
}

function termsOf(costs: string, treatment: "included" | "excluded"): PriceTerms {
  const hasTax = TAX_AS_COST.test(costs);
  const fees = feesIn(costs, treatment === "included" ? "seller" : "buyer");
  const ratePercent = hasTax && fees.length === 0 ? rateIn(costs) : undefined;
  return {
    tax: hasTax ? { treatment, ...(ratePercent !== undefined ? { ratePercent } : {}) } : { treatment: "unknown" },
    fees,
  };
}

function readClause(clause: string): PriceTerms {
  const excluded = SUBJECT_EXCLUDES.exec(clause) ?? LEADING_EXCLUDES.exec(clause);
  if (excluded) return termsOf(excluded[1] ?? "", "excluded");
  const included = SUBJECT_INCLUDES.exec(clause);
  if (included) return DOUBTFUL.test(clause) ? NO_TERMS : termsOf(included[1] ?? "", "included");
  const added = COSTS_ADDED.exec(clause);
  if (added) return termsOf(clause.slice(0, added.index), "excluded");
  const covered = COSTS_INCLUDED.exec(clause);
  if (covered && !DOUBTFUL.test(clause)) return termsOf(clause.slice(0, covered.index), "included");
  return NO_TERMS;
}

/** Combines statements about the same price. Two different payers for one fee leave the payer unknown. */
export function mergeTerms(a: PriceTerms, b: PriceTerms): PriceTerms {
  const fees = a.fees.map((fee) => {
    const other = b.fees.find((item) => item.kind === fee.kind);
    if (!other || other.paidBy === fee.paidBy) return fee;
    return { kind: fee.kind, label: fee.label, paidBy: "unknown" as const };
  });
  return {
    tax: mergeTax(a.tax, b.tax),
    fees: [...fees, ...b.fees.filter((fee) => !fees.some((item) => item.kind === fee.kind))],
  };
}

/** Reads tax and fee sentences such as "Prices exclude applicable taxes and payment provider fees." */
export function readPriceTerms(blocks: readonly string[]): PriceTerms {
  let terms = NO_TERMS;
  let conflict = false;
  for (const block of blocks) {
    const text = block.replace(/\b(incl|excl|inc|exc)\./gi, "$1").replace(/\s+/g, " ");
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      if (sentence.length > 300 || sentence.trim().endsWith("?")) continue;
      const [head = "", ...tails] = sentence.split(/\s*(?:;|,?\s(?:but|while|tetapi|namun|tapi))\s/i);
      for (const clause of [head, ...tails.map((tail) => `prices ${tail}`)]) {
        const found = readClause(clause.trim());
        if (terms.tax.treatment !== "unknown" && found.tax.treatment !== "unknown" && terms.tax.treatment !== found.tax.treatment) {
          conflict = true;
        }
        terms = mergeTerms(terms, found);
      }
    }
  }
  return conflict ? { tax: { treatment: "unknown" }, fees: terms.fees } : terms;
}

/** Tax wording inside a price card or table row. It applies to that one price only. */
export function readLocalTerms(blocks: readonly string[]): PriceTerms {
  let terms = readPriceTerms(blocks);
  for (const block of blocks) {
    const { tax, rest } = takeTaxWording(block);
    if (/^[\s.,:;()*]*$/.test(rest)) terms = mergeTerms(terms, { tax, fees: [] });
  }
  return terms;
}
