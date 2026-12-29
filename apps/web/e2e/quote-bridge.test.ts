import { createServer } from "node:http";
import { verifyQuote } from "@xvois/trust";
import { chromium } from "playwright-core";
import { expect, inject, it } from "vitest";
import { compareQuoteContract } from "../lib/server/quote-contract";

it("lets an independent browser origin discover and verify a read-only quote through the bridge", async () => {
  const base = inject("baseUrl");
  const manifest = await (await fetch(`${base}/agent-manifest.json`)).json();
  expect(manifest.actions.bridge).toBe("./bridge/action-bridge.html");
  const bridgeUrl = new URL(manifest.actions.bridge, base).href;
  const caller = createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html><title>Independent buyer agent</title>");
  });
  await new Promise<void>((resolve) => caller.listen(0, "127.0.0.1", resolve));
  const address = caller.address();
  if (!address || typeof address === "string") throw new Error("No caller port");
  try {
    const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" });
    try {
      // The other files ask for quotes too, and the server counts them for each address.
      const from = { "x-forwarded-for": "198.51.100.24" };
      const page = await browser.newPage({ extraHTTPHeaders: from });
      await page.goto(`http://127.0.0.1:${address.port}`);
      const result = await page.evaluate(async (target) => {
        const protocol = "nsdeploy-actions-v1";
        const frame = document.createElement("iframe");
        const origin = new URL(target).origin;
        const channel = new MessageChannel();
        const ready = new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("The bridge did not respond")), 5_000);
          function connect(event: MessageEvent) {
            if (event.source !== frame.contentWindow || event.origin !== origin || event.data?.protocol !== protocol) return;
            window.removeEventListener("message", connect);
            clearTimeout(timer);
            frame.contentWindow?.postMessage({ protocol, type: "connect" }, origin, [channel.port2]);
            resolve();
          }
          window.addEventListener("message", connect);
        });
        frame.src = target;
        document.body.append(frame);
        await ready;
        async function send(id: number, message: Record<string, unknown>) {
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("No bridge result")), 5_000);
            channel.port1.onmessage = ({ data }) => {
              if (data.id !== id) return;
              clearTimeout(timer);
              resolve(data);
            };
            channel.port1.postMessage({ id, ...message });
          });
        }
        const args = { seller: "acmemail.example", offerId: "offer_start" };
        const catalog = await send(1, { type: "catalog" });
        const invalid = await send(2, { type: "execute", requestId: "budget", name: "request_quote", args: { ...args, maxTotal: 999 } });
        const result = await send(3, { type: "execute", requestId: "quote", name: "request_quote", args });
        const repeat = await send(4, { type: "execute", requestId: "quote", name: "request_quote", args });
        const order = await send(5, { type: "execute", requestId: "order", name: "place_order", args });
        channel.port1.close();
        return { catalog, invalid, result, repeat, order };
      }, bridgeUrl);
      expect(result.catalog).toMatchObject({ ok: true, value: [{ name: "request_quote", effect: "read" }] });
      expect(result.invalid).toMatchObject({ ok: false });
      expect(result.repeat).toMatchObject({ ok: false });
      expect(result.order).toMatchObject({ ok: false });
      expect(result.result).toMatchObject({ ok: true, value: { quote: { totals: { total: { amount: 99_000, currency: "IDR" } } } } });
      const { value } = result.result as { value: { quote: unknown } };
      const publicKey = inject("sellerKey");
      expect(verifyQuote(value.quote, { publicKey, expected: { domain: "acmemail.example" } }).valid).toBe(true);
      const schema = await fetch(`${base}/.well-known/xvois-quote-schema.json`);
      expect(schema.ok).toBe(true);
      expect(schema.headers.get("access-control-allow-origin")).toBe("*");
      expect(await schema.json()).toMatchObject({
        properties: { signature: { type: "object" }, priceBasis: { enum: ["firm", "indicative"] } },
      });
      const direct = await fetch(`${base}/api/quotes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...from },
        body: JSON.stringify({ seller: "acmemail.example", offerId: "offer_start", request: { quantity: 1 } }),
      });
      expect(direct.ok).toBe(true);
      const { quote } = await direct.json();
      expect(compareQuoteContract({ quote: value.quote, publicKey }, { quote, publicKey })).toEqual({ status: "match", differences: [] });
      const headers = (await fetch(base)).headers;
      expect(headers.get("x-frame-options")).toBe("DENY");
      expect(headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    } finally {
      await browser.close();
    }
  } finally {
    caller.closeAllConnections();
    await new Promise<void>((resolve, reject) => caller.close((error) => (error ? reject(error) : resolve())));
  }
});
