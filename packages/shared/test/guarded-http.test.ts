import { readdir, readFile } from "node:fs/promises";
import { createServer, type RequestListener, type Server } from "node:http";
import { type AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guardedRequest } from "../src/index.js";

const servers: Server[] = [];

async function serve(listener: RequestListener, host = "127.0.0.1", port = 0): Promise<number> {
  const server = createServer(listener);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  return (server.address() as AddressInfo).port;
}

const local = { allowLoopback: true, resolver: async () => ["127.0.0.1"] };

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    }),
  );
});

describe("guardedRequest and DNS rebinding", () => {
  it("connects to the address it checked when DNS changes its answer before the connection", async () => {
    const port = await serve((_request, response) => response.end("checked"));
    await serve((_request, response) => response.end("rebound"), "127.0.0.2", port);
    const answers = [["127.0.0.1"], ["127.0.0.2"]];
    const resolver = vi.fn(async () => answers.shift() ?? ["127.0.0.2"]);
    const response = await guardedRequest(`http://rebind.invalid:${port}/`, { allowLoopback: true, resolver });
    expect(response.text()).toBe("checked");
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it("hands the socket only checked public addresses, never a later private answer", async () => {
    const offered: unknown[] = [];
    vi.spyOn(Socket.prototype, "connect").mockImplementation(function (this: Socket, ...args: unknown[]) {
      const [options] = (Array.isArray(args[0]) ? args[0] : args) as [{ host: string; lookup: (...input: unknown[]) => void }];
      options.lookup(options.host, { all: true }, (_error: unknown, addresses: unknown) => offered.push(addresses));
      setImmediate(() => this.destroy(new Error("no network in tests")));
      return this;
    });
    const answers = [["93.184.216.34", "2606:4700:4700::1111"], ["169.254.169.254"]];
    const resolver = vi.fn(async () => answers.shift() ?? ["169.254.169.254"]);
    await expect(guardedRequest("http://rebind.invalid/", { resolver })).rejects.toMatchObject({ code: "FETCH_FAILED" });
    expect(offered).toEqual([
      [
        { address: "93.184.216.34", family: 4 },
        { address: "2606:4700:4700::1111", family: 6 },
      ],
    ]);
    expect(resolver).toHaveBeenCalledTimes(1);
  });

  it("refuses the host when any one address is private", async () => {
    const connect = vi.spyOn(Socket.prototype, "connect");
    const resolver = async () => ["93.184.216.34", "64:ff9b::a9fe:a9fe"];
    await expect(guardedRequest("http://mixed.invalid/", { resolver })).rejects.toMatchObject({ code: "BLOCKED_URL" });
    expect(connect).not.toHaveBeenCalled();
  });

  it("does not reuse a connection that an earlier request opened to another address", async () => {
    const port = await serve((_request, response) => response.end("first"));
    await serve((_request, response) => response.end("second"), "127.0.0.2", port);
    const url = `http://pool.invalid:${port}/`;
    const first = await guardedRequest(url, { allowLoopback: true, resolver: async () => ["127.0.0.1"] });
    const second = await guardedRequest(url, { allowLoopback: true, resolver: async () => ["127.0.0.2"] });
    expect([first.text(), second.text()]).toEqual(["first", "second"]);
  });
});

describe("guardedRequest redirects", () => {
  it("returns a redirect without following it by default", async () => {
    const port = await serve((_request, response) => response.writeHead(302, { location: "http://127.0.0.1:1/" }).end());
    const response = await guardedRequest(`http://site.invalid:${port}/`, local);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("http://127.0.0.1:1/");
  });

  it("checks every redirect target again", async () => {
    let hits = 0;
    const secret = await serve((_request, response) => {
      hits += 1;
      response.end("secret");
    }, "127.0.0.2");
    const port = await serve((_request, response) => response.writeHead(302, { location: `http://inside.invalid:${secret}/` }).end());
    const resolver = vi.fn(async (host: string) => (host === "inside.invalid" ? ["10.0.0.5"] : ["127.0.0.1"]));
    await expect(guardedRequest(`http://site.invalid:${port}/`, { allowLoopback: true, resolver, maxRedirects: 3 })).rejects.toMatchObject({
      code: "BLOCKED_URL",
    });
    expect(resolver.mock.calls.map(([host]) => host)).toEqual(["site.invalid", "inside.invalid"]);
    expect(hits).toBe(0);
  });

  it("refuses a redirect to another scheme and stops after the limit", async () => {
    const port = await serve((request, response) =>
      response.writeHead(302, { location: request.url === "/file" ? "file:///etc/passwd" : "/again" }).end(),
    );
    const options = { ...local, maxRedirects: 2 };
    await expect(guardedRequest(`http://site.invalid:${port}/file`, options)).rejects.toMatchObject({ code: "BLOCKED_URL" });
    await expect(guardedRequest(`http://site.invalid:${port}/loop`, options)).rejects.toMatchObject({ code: "TOO_MANY_REDIRECTS" });
  });

  it("drops caller headers when a redirect leaves the origin", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const other = await serve((request, response) => {
      seen.push(request.headers);
      response.end("ok");
    });
    const port = await serve((_request, response) => response.writeHead(302, { location: `http://other.invalid:${other}/` }).end());
    const headers = { Authorization: "Bearer a", "X-Api-Key": "b", Accept: "text/plain" };
    await guardedRequest(`http://site.invalid:${port}/`, { ...local, headers, maxRedirects: 1 });
    expect(seen[0]).toMatchObject({ accept: "text/plain" });
    expect(seen[0]).not.toHaveProperty("authorization");
    expect(seen[0]).not.toHaveProperty("x-api-key");
  });

  it("does not follow redirects for a request with a side effect", async () => {
    await expect(guardedRequest("http://site.invalid/", { ...local, method: "POST", maxRedirects: 1 })).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
  });
});

describe("guardedRequest limits", () => {
  it("sends method, headers, and body, and keeps control of the framing headers", async () => {
    let seen: unknown;
    const port = await serve((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        seen = { method: request.method, headers: request.headers, body: Buffer.concat(chunks).toString("utf8") };
        response.writeHead(201, { "x-reply": "yes" }).end("made");
      });
    });
    const response = await guardedRequest(`http://hook.invalid:${port}/in`, {
      ...local,
      method: "post",
      headers: { "webhook-id": "msg_1", Host: "evil.invalid", "Content-Length": "1", "Transfer-Encoding": "chunked" },
      body: '{"n":"é"}',
    });
    expect(response).toMatchObject({ status: 201, url: `http://hook.invalid:${port}/in` });
    expect(response.headers.get("x-reply")).toBe("yes");
    expect(seen).toMatchObject({
      method: "POST",
      headers: { "webhook-id": "msg_1", host: `hook.invalid:${port}`, "content-length": "10" },
      body: '{"n":"é"}',
    });
  });

  it("stops at the byte limit, declared or not", async () => {
    const port = await serve((request, response) => {
      if (request.url === "/declared") response.writeHead(200, { "content-length": "5000" });
      response.write("x".repeat(2_000));
    });
    for (const path of ["/declared", "/streamed"]) {
      await expect(guardedRequest(`http://big.invalid:${port}${path}`, { ...local, maxBytes: 1_000 })).rejects.toMatchObject({
        code: "RESPONSE_TOO_LARGE",
      });
    }
  });

  it("applies one deadline to DNS, headers, a slow body, and all redirects together", async () => {
    const port = await serve((request, response) => {
      if (request.url === "/silent") return;
      if (request.url === "/drip") {
        const timer = setInterval(() => response.write("."), 20);
        response.on("close", () => clearInterval(timer));
        return;
      }
      setTimeout(() => response.writeHead(302, { location: "/hop" }).end(), 60);
    });
    const base = `http://slow.invalid:${port}`;
    const started = Date.now();
    const timeout = { code: "FETCH_TIMEOUT" };
    await Promise.all([
      expect(guardedRequest(`${base}/silent`, { ...local, timeoutMs: 150 })).rejects.toMatchObject(timeout),
      expect(guardedRequest(`${base}/drip`, { ...local, timeoutMs: 150 })).rejects.toMatchObject(timeout),
      expect(guardedRequest(`${base}/hop`, { ...local, timeoutMs: 150, maxRedirects: 50 })).rejects.toMatchObject(timeout),
      expect(guardedRequest(base, { ...local, timeoutMs: 150, resolver: () => new Promise(() => {}) })).rejects.toMatchObject(timeout),
    ]);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("reports cancellation and connection failures with their own codes", async () => {
    const port = await serve((request, response) => {
      if (request.url === "/cut") response.socket?.destroy();
    });
    const controller = new AbortController();
    const pending = guardedRequest(`http://site.invalid:${port}/wait`, { ...local, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    await expect(guardedRequest(`http://site.invalid:${port}/`, { ...local, signal: controller.signal })).rejects.toMatchObject({
      code: "REQUEST_CANCELLED",
    });
    await expect(guardedRequest(`http://site.invalid:${port}/cut`, local)).rejects.toMatchObject({ code: "FETCH_FAILED" });
  });

  it("keeps query strings out of error messages", async () => {
    const port = await serve((_request, response) => response.socket?.destroy());
    const error = await guardedRequest(`http://site.invalid:${port}/p?token=hunter2`, local).catch((caught: Error) => caught);
    expect((error as Error).message).toContain("/p");
    expect((error as Error).message).not.toContain("hunter2");
  });

  it("blocks loopback unless it is explicitly allowed", async () => {
    let hits = 0;
    const port = await serve((_request, response) => {
      hits += 1;
      response.end();
    });
    await expect(guardedRequest(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({ code: "BLOCKED_URL" });
    expect(hits).toBe(0);
    expect((await guardedRequest(`http://127.0.0.1:${port}/`, { allowLoopback: true })).status).toBe(200);
  });
});

describe("package index", () => {
  it("imports no Node module, so it also loads where Node networking does not exist", async () => {
    const root = new URL("../src/", import.meta.url);
    for (const file of await readdir(root)) {
      const source = await readFile(new URL(file, root), "utf8");
      expect(source, file).not.toMatch(/^\s*(?:import|export)\s+(?!type\b)[^;]*from\s+"node:/m);
      expect(source, file).not.toMatch(/=\s*(?:await\s+)?import\(/);
    }
  });
});
