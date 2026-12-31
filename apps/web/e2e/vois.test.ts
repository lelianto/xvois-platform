import { createRequire } from "node:module";
import { expect, inject, it } from "vitest";

const { WebSocket } = createRequire(import.meta.url)("ws") as {
  WebSocket: new (
    url: string,
    options: { origin: string },
  ) => { on(event: string, listener: (value: { message?: string }) => void): void; close(): void };
};

it("takes conversations only from its own pages", async () => {
  const url = inject("baseUrl").replace(/^http/, "ws");
  const outcome = (path: string, origin: string) =>
    new Promise<string>((done) => {
      const socket = new WebSocket(`${url}${path}`, { origin });
      socket.on("open", () => {
        socket.close();
        done("open");
      });
      socket.on("error", (error) => done(error.message ?? ""));
    });
  expect(await outcome("/api/vois/live", "https://example.com")).toContain("403");
  expect(await outcome("/api/vois/live", inject("baseUrl"))).toBe("open");
  expect(await outcome("/api/other", inject("baseUrl"))).not.toBe("open");
});
