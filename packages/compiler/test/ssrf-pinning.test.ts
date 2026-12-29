import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { safeFetchHtml } from "../src/index.js";

describe("SSRF DNS pinning", () => {
  it("uses the first DNS answer for the check and for the connection", async () => {
    const pages = ["checked", "rebound"].map((body) =>
      createServer((_request, response) => response.writeHead(200, { "content-type": "text/html" }).end(body)),
    );
    const [checked, rebound] = pages as [(typeof pages)[0], (typeof pages)[0]];
    await new Promise<void>((resolve) => checked.listen(0, "127.0.0.1", resolve));
    const { port } = checked.address() as AddressInfo;
    await new Promise<void>((resolve) => rebound.listen(port, "127.0.0.2", resolve));
    const answers = ["127.0.0.1", "127.0.0.2"];
    try {
      const page = await safeFetchHtml(`http://rebind.invalid:${port}/`, {
        allowLoopback: true,
        resolver: async () => [answers.shift() ?? "127.0.0.2"],
      });
      expect(page.body).toBe("checked");
      expect(answers).toEqual(["127.0.0.2"]);
    } finally {
      await Promise.all(pages.map((server) => new Promise((resolve) => server.close(resolve))));
    }
  });

  it("connects to the validated resolver address instead of re-resolving the hostname", async () => {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end("<html><body><p>pinned-ok</p></body></html>");
    });
    await new Promise<void>((resolveListen) => server.listen(0, "127.0.0.1", () => resolveListen()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    try {
      const page = await safeFetchHtml(`http://rebind.invalid:${port}/`, {
        allowLoopback: true,
        resolver: async () => ["127.0.0.1"],
        timeoutMs: 3000,
      });
      expect(page.status).toBe(200);
      expect(page.body).toContain("pinned-ok");
    } finally {
      await new Promise<void>((resolveClose, rejectClose) => {
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      });
    }
  });
});
