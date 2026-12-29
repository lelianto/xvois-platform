import { guardedRequest, type GuardedRequestOptions } from "@xvois/shared";
import { z } from "zod";

const card = z.object({
  supportedInterfaces: z.array(z.object({ url: z.string(), protocolBinding: z.string(), protocolVersion: z.string() })).max(20),
});
const reply = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.string(),
  result: z.object({ message: z.object({ parts: z.array(z.object({ data: z.unknown().optional() })).max(20) }) }),
});
const keyFile = z.object({
  domain: z.string(),
  keys: z
    .array(
      z.object({
        keyId: z.string(),
        publicKey: z.string(),
        alg: z.string(),
        status: z.string(),
        use: z.array(z.string()),
      }),
    )
    .max(20),
});

/** Contact a configured seller using only its own HTTPS origin and a bounded A2A call. */
export async function comparisonPeer(
  domain: string,
  signal: AbortSignal,
  network: Pick<GuardedRequestOptions, "resolver" | "fetchImpl"> = {},
) {
  const origin = `https://${domain}`;
  async function json(url: string, body?: string) {
    const response = await guardedRequest(url, {
      ...network,
      signal,
      maxBytes: 256_000,
      timeoutMs: 3_500,
      ...(!body ? { maxRedirects: 0 } : {}),
      ...(body ? { method: "POST", body } : {}),
      headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json", "A2A-Version": "1.0" } : {}) },
      checkResponse: ({ status, headers }) => {
        if (status !== 200 || !/^application\/(?:a2a\+)?json\b/i.test(headers.get("content-type") ?? "")) {
          throw new Error("The seller did not return JSON.");
        }
      },
    });
    return JSON.parse(response.text()) as unknown;
  }
  const { supportedInterfaces } = card.parse(await json(`${origin}/.well-known/agent-card.json`));
  const endpoint = supportedInterfaces.find(({ url, protocolBinding, protocolVersion }) => {
    if (protocolBinding !== "JSONRPC" || protocolVersion !== "1.0" || !URL.canParse(url)) return false;
    const target = new URL(url);
    return target.origin === origin && !target.username && !target.password && !target.hash;
  });
  if (!endpoint) throw new Error("The seller does not advertise a same-origin A2A 1.0 endpoint.");
  const endpointUrl = endpoint.url;

  async function send(action: string, fields: Record<string, unknown>) {
    const id = crypto.randomUUID();
    const body = {
      jsonrpc: "2.0",
      id,
      method: "SendMessage",
      params: { message: { messageId: id, role: "ROLE_USER", parts: [{ data: { ...fields, action } }] } },
    };
    const response = reply.parse(await json(endpointUrl, JSON.stringify(body)));
    if (response.id !== id) throw new Error("The seller returned an unrelated result.");
    return response.result.message.parts.find(({ data }) => data !== undefined)?.data;
  }

  return {
    search: (fields: { billingUnit: string; offerIds: string[]; limit: number }) => send("search_offers", fields),
    quote: (fields: { offerId: string; request: { quantity: number } }) => send("request_quote", fields),
    async keys() {
      const file = keyFile.parse(await json(`${origin}/.well-known/xvois-keys.json`));
      if (file.domain !== domain) throw new Error("This key file belongs to a different seller.");
      return { keys: file.keys.filter(({ status, alg, use }) => status === "active" && alg === "ed25519" && use.includes("quote")) };
    },
  };
}
