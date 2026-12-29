import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { safeFetchHtml, type FetchResponseLike } from "../src/index.js";

describe("streaming response cap", () => {
  it("aborts an oversized response instead of buffering the whole body", async () => {
    let written = 0;
    const chunk = Buffer.alloc(1_000, 0x78);
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      let sent = 0;
      const timer = setInterval(() => {
        if (response.destroyed || sent >= 10) {
          clearInterval(timer);
          response.end();
          return;
        }
        sent += 1;
        written += chunk.length;
        response.write(chunk);
      }, 5);
      response.on("close", () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    try {
      await expect(
        safeFetchHtml(`http://127.0.0.1:${port}/`, {
          allowLoopback: true,
          allowedContentTypes: ["application/json"],
          maxBytes: 500,
        }),
      ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(written).toBeLessThan(5_000);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("caps a custom fetchImpl stream without buffering the whole body", async () => {
    let chunksPulled = 0;
    const fetchImpl = async (url: string): Promise<FetchResponseLike> => ({
      url,
      status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
      body: {
        async *[Symbol.asyncIterator]() {
          try {
            for (let index = 0; index < 10; index += 1) {
              chunksPulled += 1;
              yield Buffer.alloc(1_000, 0x78);
            }
          } finally {
            // Stop producing once the consumer closes the iterator.
          }
        },
      },
      text: async () => {
        throw new Error("text() should not be called when a stream body is provided");
      },
    });

    await expect(
      safeFetchHtml("https://tours.example/data", {
        fetchImpl,
        resolver: async () => ["93.184.216.34"],
        allowLoopback: true,
        allowedContentTypes: ["application/json"],
        maxBytes: 1_500,
      }),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    expect(chunksPulled).toBeLessThanOrEqual(2);
  });

  it("reads a custom fetchImpl stream body within the limit", async () => {
    const fetchImpl = async (url: string): Promise<FetchResponseLike> => ({
      url,
      status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
      body: (async function* () {
        yield '{"tours":';
        yield '["harbor"]}';
      })(),
      text: async () => {
        throw new Error("text() should not be called when a stream body is provided");
      },
    });
    const page = await safeFetchHtml("https://tours.example/data", {
      fetchImpl,
      resolver: async () => ["93.184.216.34"],
      allowLoopback: true,
      allowedContentTypes: ["application/json"],
      maxBytes: 1_000,
    });
    expect(page.body).toBe('{"tours":["harbor"]}');
  });

  it("rejects an oversized declared content-length before reading the body", async () => {
    let bodyRead = false;
    const fetchImpl = async (url: string): Promise<FetchResponseLike> => ({
      url,
      status: 200,
      headers: {
        get: (name: string) => {
          const key = name.toLowerCase();
          if (key === "content-type") return "application/json";
          if (key === "content-length") return "5000";
          return null;
        },
      },
      text: async () => {
        bodyRead = true;
        return "x".repeat(5_000);
      },
    });
    await expect(
      safeFetchHtml("https://tours.example/data", {
        fetchImpl,
        resolver: async () => ["93.184.216.34"],
        allowLoopback: true,
        allowedContentTypes: ["application/json"],
        maxBytes: 1_000,
      }),
    ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
    expect(bodyRead).toBe(false);
  });

  it("keeps the timeout active while a custom fetch body is stalled", async () => {
    let aborted = false;
    const fetchImpl = async (url: string, init: { signal: AbortSignal }): Promise<FetchResponseLike> => ({
      url,
      status: 200,
      headers: { get: (name: string) => (name.toLowerCase() === "content-type" ? "application/json" : null) },
      body: {
        async *[Symbol.asyncIterator]() {
          await new Promise<void>((resolve) => {
            init.signal.addEventListener(
              "abort",
              () => {
                aborted = true;
                resolve();
              },
              { once: true },
            );
          });
          yield "late";
        },
      },
      text: async () => "",
    });
    await expect(
      safeFetchHtml("https://tours.example/data", {
        fetchImpl,
        resolver: async () => ["93.184.216.34"],
        allowLoopback: true,
        allowedContentTypes: ["application/json"],
        maxBytes: 1_000,
        timeoutMs: 50,
      }),
    ).rejects.toMatchObject({ code: "FETCH_TIMEOUT" });
    expect(aborted).toBe(true);
  });

  it("propagates an external abort signal to a custom fetchImpl", async () => {
    const controller = new AbortController();
    let receivedSignal: AbortSignal | undefined;
    const fetchImpl = async (_url: string, init: { signal: AbortSignal }): Promise<FetchResponseLike> => {
      receivedSignal = init.signal;
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    };
    const pending = safeFetchHtml("https://tours.example/slow", {
      fetchImpl,
      resolver: async () => ["93.184.216.34"],
      allowLoopback: true,
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    expect(receivedSignal?.aborted).toBe(true);
  });
});
