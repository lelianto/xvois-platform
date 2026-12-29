import { formatMoney } from "@/lib/quote-check";
import type { Quote } from "@xvois/trust";

const phrases = {
  quote: ["Penawaran contoh", "Ini penawaran contoh"],
  refused: ["Saya tidak dapat memenuhi permintaan itu.", "Permintaan itu tidak dapat saya proses."],
  locked: ["Negosiasi dijeda. Pemilik perlu meninjau.", "Negosiasi menunggu tinjauan pemilik."],
  agreed: ["Penawaran contoh disepakati.", "Kesepakatan contoh tercatat."],
} as const;

export type NegotiationStatus = keyof typeof phrases;
export type PhraseSelector = (allowed: readonly string[]) => Promise<string>;

export async function negotiationReply(status: NegotiationStatus, quote: Quote | undefined, select?: PhraseSelector): Promise<string> {
  const allowed: readonly string[] = phrases[status];
  const selected = select ? await select([...allowed]).catch(() => undefined) : undefined;
  const text = selected !== undefined && allowed.includes(selected) ? selected : allowed[0];
  return status === "quote" && quote ? `${text}: ${formatMoney(quote.totals.total)}.` : text;
}
