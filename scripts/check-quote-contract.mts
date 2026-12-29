import { readFile } from "node:fs/promises";
import { verifyQuote } from "@xvois/trust";
import { z } from "zod";
import { findSellerKey } from "../apps/web/lib/quote-check.js";
import { compareQuoteContract } from "../apps/web/lib/server/quote-contract.js";

const capture = z.object({ quote: z.unknown(), publicKey: z.string() });
const json = async (path: string) => JSON.parse(await readFile(path, "utf8")) as unknown;
const [mode, first, second, domain, offerId] = process.argv.slice(2);

try {
  if (mode === "compare" && first && second) {
    const result = compareQuoteContract(capture.parse(await json(first)), capture.parse(await json(second)));
    console.log(JSON.stringify(result));
    process.exitCode = result.status === "match" ? 0 : result.status === "changed" ? 1 : 2;
  } else if (mode === "verify" && first && second && domain && offerId) {
    const envelope = z.object({ quote: z.object({ signature: z.object({ keyId: z.string() }) }) }).parse(await json(first));
    const publicKey = findSellerKey(await json(second), domain, envelope.quote.signature.keyId);
    const verified = publicKey ? verifyQuote(await json(first), { publicKey, expected: { domain, offerId } }) : undefined;
    console.log(JSON.stringify({ verified: verified?.valid ?? false }));
    process.exitCode = verified?.valid ? 0 : 1;
  } else {
    throw new Error("Use compare BASELINE CANDIDATE or verify QUOTE_RESPONSE SELLER_KEYS DOMAIN OFFER_ID.");
  }
} catch (error) {
  console.error(error instanceof Error && error.message.startsWith("Use ") ? error.message : "The quote inputs could not be read.");
  process.exitCode = 2;
}
