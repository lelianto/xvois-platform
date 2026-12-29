import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createIsolatedReader } from "../src/isolated-reader.js";

const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

function serve(html: string): Promise<string> {
  const server = createServer((request, response) => {
    if (request.url !== "/") return void response.writeHead(404).end();
    response.writeHead(200, { "content-type": "text/html" }).end(html);
  });
  servers.push(server);
  return new Promise((done) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      done(`http://shop.localhost:${typeof address === "object" && address ? address.port : 0}/`);
    });
  });
}
const reader = (limits: { stuckMs?: number; totalMs?: number } = {}) =>
  createIsolatedReader({
    script: resolve(import.meta.dirname, "../src/reader-worker.ts"),
    execArgv: ["--import", "tsx"],
    allowLoopback: true,
    ...limits,
  });

describe("reading a website apart from the server", () => {
  it("gives the same content and the same errors as the reader itself", async () => {
    const url = await serve("<title>Ana's Bikes</title><h1>Hours</h1><p>Open from nine.</p>");
    expect(await reader().read(url)).toMatchObject({ siteUrl: url, pages: [{ url, text: expect.stringContaining("Open from nine.") }] });
    const gone = await serve("");
    servers.at(-1)?.close();
    servers.at(-1)?.closeAllConnections();
    await expect(reader().read(gone)).rejects.toMatchObject({ code: "FETCH_FAILED", message: expect.stringContaining("could not open") });
  });

  it("reads no more pages than it is told to", async () => {
    const url = await serve("<title>Shop</title><p>Lamps.</p><a href='/a'>A</a><a href='/b'>B</a>");
    const options = { script: resolve(import.meta.dirname, "../src/reader-worker.ts"), execArgv: ["--import", "tsx"], allowLoopback: true };
    const all = await createIsolatedReader(options).read(url);
    expect(all.skipped).toHaveLength(2);
    expect((await createIsolatedReader({ ...options, limits: { maxPages: 1 } }).read(url)).skipped).toEqual([]);
  });

  it.each([
    ["deep nesting", "<div>".repeat(200_000)],
    ["open tags without an end", "<a ".repeat(330_000)],
  ])("stops a page that would freeze the server: %s", { timeout: 20_000 }, async (_name, html) => {
    const url = await serve(html);
    let late = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      late = Math.max(late, performance.now() - last);
      last = performance.now();
    }, 20);
    await expect(reader({ stuckMs: 2_000 }).read(url)).rejects.toMatchObject({ code: "FETCH_TIMEOUT" });
    clearInterval(timer);
    // Everybody else is still served while the page is read.
    expect(late).toBeLessThan(1_000);
  });

  it("gives the page nothing of the server to find", async () => {
    process.env.XVOIS_TEST_SECRET = "for this test";
    const url = await serve("<p>Hello there</p>");
    const seen = await createIsolatedReader({
      script: new URL(
        `data:text/javascript,import{parentPort}from"node:worker_threads";parentPort.postMessage({error:{code:"FETCH_FAILED",message:String(process.env.XVOIS_TEST_SECRET)}})`,
      ),
      allowLoopback: true,
    })
      .read(url)
      .catch((error: Error) => error.message);
    delete process.env.XVOIS_TEST_SECRET;
    expect(seen).toBe("undefined");
  });
});
