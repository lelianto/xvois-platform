import { fetchRobotsPolicy } from "@xvois/compiler";
import { guardedRequest } from "@xvois/shared";
import { chromium, type Page, type Request } from "playwright-core";

/** A clean, read-only browser for one configured public pricing page. */
export async function withPublicPricingPage<T>(
  source: string,
  options: { local: boolean; executablePath?: string; allowAsset: (request: Request, url: URL) => boolean },
  read: (page: Page) => Promise<T>,
): Promise<T> {
  const { local, executablePath, allowAsset } = options;
  const origin = new URL(source).origin;
  const robots = await fetchRobotsPolicy(origin, { timeoutMs: 6_000, allowLoopback: local });
  if (!robots.isAllowed(source)) throw new Error("The pricing page disallows this reader.");
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    timeout: 10_000,
    chromiumSandbox: true,
    proxy: { server: "http://127.0.0.1:9", bypass: "<-loopback>" },
    args: ["--disable-background-networking", "--disable-quic", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"],
  });
  const cutoff = setTimeout(() => void browser.close().catch(() => undefined), 30_000);
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 852 },
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    let requests = 0;
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const document = request.url() === source && request.resourceType() === "document";
      if (
        request.method() !== "GET" ||
        (!document && !allowAsset(request, url)) ||
        (url.origin === origin && !robots.isAllowed(url.href)) ||
        ++requests > 96
      )
        return route.abort();
      try {
        const response = await guardedRequest(url.href, {
          allowLoopback: local && url.origin === origin,
          timeoutMs: 8_000,
          maxBytes: document ? 4_000_000 : 3_000_000,
          headers: { "user-agent": "XVOIS-Pricing-Reader/0.2.0", accept: request.headers().accept ?? "*/*" },
        });
        if (response.status !== 200) return route.abort();
        const allowed = ["content-type", "content-security-policy", "access-control-allow-origin", "cross-origin-resource-policy"];
        const headers = Object.fromEntries(
          allowed.flatMap((name) => {
            const value = response.headers.get(name);
            return value ? [[name, value]] : [];
          }),
        );
        await route.fulfill({ status: 200, headers, body: Buffer.from(response.body) });
      } catch {
        await route.abort().catch(() => undefined);
      }
    });
    const page = await context.newPage();
    await page.goto(source, { waitUntil: "load", timeout: 25_000 });
    return await read(page);
  } finally {
    clearTimeout(cutoff);
    await browser.close();
  }
}
