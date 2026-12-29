import { setTimeout as wait } from "node:timers/promises";
import { canQuote } from "./quote-desk";
import { logError } from "./log";
import type { Seller, SellerDirectory } from "./sellers";
import { isLive } from "./sellers";

export interface ExampleSeller {
  domain: string;
  name: string;
}

/** The home page never waits longer than this for the store. */
const WAIT_MS = 1_500;

const shows = (seller: Seller): boolean =>
  isLive(seller) &&
  canQuote(seller) &&
  seller.approved().offers.some(({ price }) => price.priceType === "fixed" && (price.amount?.amount ?? 0) > 0);

/** A live shop with a price that can be signed, so a buyer can ask for a quote there. Undefined when there is none. */
export async function exampleSeller(sellers: Pick<SellerDirectory, "live">, waitMs = WAIT_MS): Promise<ExampleSeller | undefined> {
  const done = new AbortController();
  const search = async () => (await sellers.live()).find(shows);
  try {
    const found = await Promise.race([search(), wait(waitMs, undefined, { signal: done.signal })]);
    return found && { domain: found.domain, name: found.name };
  } catch (error) {
    logError("no example shop could be read", error);
    return undefined;
  } finally {
    done.abort();
  }
}
