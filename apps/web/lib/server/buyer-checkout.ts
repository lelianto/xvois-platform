import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { Store } from "@xvois/store";
import type { Quote } from "@xvois/trust";
import { z } from "zod";

const domain = z
  .string()
  .regex(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/)
  .max(253);
const clients = z.record(
  z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .refine((id) => id !== "vois"),
  z.object({
    tokenHash: z.string().regex(/^[0-9a-f]{64}$/),
    sellers: z.array(domain).min(1).max(100),
    independentSellers: z.array(domain).max(100).optional(),
  }),
);
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const REQUESTS = "commerce_buyer_checkout_requests";
const INTENTS = "commerce_buyer_checkout_intents";
type Request = { buyerAgent: string; seller: string; messageId: string; quoteHash: string; independent?: boolean };
type Intent = Request & { id: string; expiresAt: string; quote?: Quote };

export function buyerCheckoutClient(config: string | undefined, bearer: string | undefined, seller: string) {
  const token = /^Bearer ([!-~]{32,256})$/i.exec(bearer ?? "")?.[1];
  if (!token || !config || config.length > 30_000) return;
  let entries: z.infer<typeof clients>;
  try {
    entries = clients.parse(JSON.parse(config));
  } catch {
    return;
  }
  const digest = Buffer.from(sha(token), "hex");
  const matches = Object.entries(entries).filter(([, client]) => timingSafeEqual(digest, Buffer.from(client.tokenHash, "hex")));
  if (matches.length !== 1 || !matches[0][1].sellers.includes(seller)) return;
  const [id, registration] = matches[0];
  return { id, independent: registration.independentSellers?.includes(seller) ?? false };
}

export function createBuyerCheckouts(store: Store) {
  return {
    prepare(input: Request, expiresAt: string, quote?: Quote): Promise<Intent | undefined> {
      const requestKey = sha(JSON.stringify([input.buyerAgent, input.messageId]));
      const id = randomUUID();
      const intent = { ...input, id, expiresAt, ...(quote && { quote }) };
      return store.transaction(async (tx) => {
        const previous = await tx.get<Intent>(REQUESTS, requestKey);
        if (previous && Date.parse(previous.expiresAt) > Date.now()) {
          return previous.quoteHash === input.quoteHash && previous.seller === input.seller ? previous : undefined;
        }
        if (previous) tx.delete(INTENTS, previous.id);
        tx.set(REQUESTS, requestKey, intent);
        tx.set(INTENTS, id, intent);
        return intent;
      });
    },
    async read(id: string): Promise<Intent | undefined> {
      if (!z.uuid().safeParse(id).success) return;
      const intent = await store.get<Intent>(INTENTS, id);
      return intent && Date.parse(intent.expiresAt) > Date.now() ? intent : undefined;
    },
  };
}
