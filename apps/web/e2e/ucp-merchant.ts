import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { UCP_VERSION } from "../lib/ucp-checkout.js";
import { keyFile, SELLER } from "../test/seller-fixture.js";

const apiPath = "/test-ucp/checkout-sessions";
const paymentPath = "/test-payment/";
const requestedItem = z.object({
  line_items: z.tuple([z.object({ item: z.object({ id: z.literal("offer_grow") }), quantity: z.literal(1) })]),
});

function respond(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
}

async function readItem(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  return requestedItem.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export async function startUcpMerchant({ partnerKey, quoteKey }: { partnerKey: string; quoteKey: string }) {
  const sessions = new Map<string, { id: string; quoteId: string; order?: string }>();
  const findCheckout = (id: string) => Array.from(sessions.values()).find((session) => session.id === id);
  const snapshot = ({ id, order }: { id: string; order?: string }) => ({
    ucp: { version: UCP_VERSION },
    id,
    currency: "IDR",
    totals: [{ type: "total", amount: 34_900_000 }],
    ...(order
      ? { status: "completed", order: { id: order } }
      : { status: "requires_escalation", continue_url: `https://${SELLER}${paymentPath}${id}` }),
  });

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const { method, url = "" } = request;
    if (url === "/.well-known/jwks.json") {
      response.setHeader("access-control-allow-origin", "*");
      return respond(response, 200, keyFile(quoteKey));
    }
    if (url === "/test-inventory") return respond(response, 200, Array.from(sessions.values()));

    if (url.startsWith(paymentPath)) {
      const session = findCheckout(url.slice(paymentPath.length));
      if (!session) return respond(response, 404, {});
      if (method === "POST") session.order ??= `order-${randomUUID()}`;
      response
        .writeHead(200, { "content-type": "text/html; charset=utf-8" })
        .end(
          session.order
            ? "<h1>Seller sandbox payment received</h1>"
            : '<h1>Seller sandbox checkout for IDR 349,000</h1><form method="post"><button>Pay in seller sandbox</button></form>',
        );
      return;
    }

    if (url === apiPath || url.startsWith(`${apiPath}/`)) {
      if (request.headers.authorization !== `Bearer ${partnerKey}`) return respond(response, 401, {});
      if (method === "POST" && url === apiPath) {
        const idempotencyKey = request.headers["idempotency-key"];
        const quoteId = request.headers["x-xvois-quote-id"];
        if (typeof idempotencyKey !== "string" || typeof quoteId !== "string" || !(await readItem(request)).success) {
          return respond(response, 422, {});
        }
        const previous = sessions.get(idempotencyKey);
        if (previous) return respond(response, previous.quoteId === quoteId ? 200 : 409, snapshot(previous));
        const session = { id: randomUUID(), quoteId };
        sessions.set(idempotencyKey, session);
        return respond(response, 201, snapshot(session));
      }
      if (method === "GET") {
        const session = findCheckout(url.slice(apiPath.length + 1));
        if (session) return respond(response, 200, snapshot(session));
      }
    }
    respond(response, 404, {});
  }
  const server = createServer((request, response) => {
    void answer(request, response).catch(() => respond(response, 400, {}));
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The UCP seller fixture has no TCP address.");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}
