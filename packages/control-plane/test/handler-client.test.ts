import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { buildHandlerRequest, invokeHttpHandler, sendHttpRequest, type ActionHandlerRecord } from "../src/index.js";

function handler(overrides: Partial<ActionHandlerRecord> = {}): ActionHandlerRecord {
  return {
    id: "handler-1",
    workspaceId: "ws-1",
    capabilityId: "submit_booking",
    method: "POST",
    url: "http://127.0.0.1:9/book",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    active: true,
    approval: {
      capabilityId: "submit_booking",
      capabilityVersion: "0.1.0",
      capabilityFingerprint: "a".repeat(64),
      domain: "127.0.0.1",
      owner: "Ada",
      approvedAt: "2026-01-01T00:00:00.000Z",
      requiresApproval: true,
    },
    ...overrides,
  };
}

async function withServer(
  onRequest: (request: IncomingMessage, body: string, response: ServerResponse) => void,
  run: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => onRequest(request, Buffer.concat(chunks).toString("utf8"), response));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("HTTP action handler client", () => {
  it("posts JSON with idempotency key and auth header from env", async () => {
    let seen: { method?: string; url?: string; headers?: IncomingMessage["headers"]; body?: string } = {};
    await withServer(
      (request, body, response) => {
        seen = { method: request.method, url: request.url, headers: request.headers, body };
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ ok: true, bookingId: "booking_42" }));
      },
      async (baseUrl) => {
        const response = await invokeHttpHandler({
          handler: handler({
            url: `${baseUrl}/book`,
            headers: { "x-client": "xvois" },
            authHeader: "authorization",
            authEnv: "TEST_BOOKING_TOKEN",
          }),
          capabilityId: "submit_booking",
          args: { name: "Ada", nights: 2 },
          taskId: "task-1",
          stepIndex: 0,
          idempotencyKey: "task-1:0",
          allowLoopback: true,
          env: { TEST_BOOKING_TOKEN: "Bearer secret-token" },
        });
        expect(response.status).toBe(200);
        expect(response.contentType).toBe("application/json");
        expect(response.body).toContain("booking_42");
        expect(seen.method).toBe("POST");
        expect(seen.url).toBe("/book");
        expect(seen.headers?.["x-client"]).toBe("xvois");
        expect(seen.headers?.["authorization"]).toBe("Bearer secret-token");
        expect(seen.headers?.["idempotency-key"]).toBe("task-1:0");
        expect(JSON.parse(seen.body ?? "{}")).toEqual({
          capabilityId: "submit_booking",
          arguments: { name: "Ada", nights: 2 },
          taskId: "task-1",
          stepIndex: 0,
          idempotencyKey: "task-1:0",
        });
      },
    );
  });

  it("supports GET with scalar query arguments and blocks loopback unless allowed", async () => {
    let seenUrl = "";
    await withServer(
      (request, _body, response) => {
        seenUrl = request.url ?? "";
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("ok");
      },
      async (baseUrl) => {
        const response = await invokeHttpHandler({
          handler: handler({ method: "GET", url: `${baseUrl}/search` }),
          capabilityId: "submit_booking",
          args: { name: "Ada", nights: 2, flag: true, nested: { skip: true } },
          taskId: "task-2",
          stepIndex: 1,
          idempotencyKey: "task-2:1",
          allowLoopback: true,
        });
        expect(response.body).toBe("ok");
        const url = new URL(seenUrl, baseUrl);
        expect(url.pathname).toBe("/search");
        expect(url.searchParams.get("name")).toBe("Ada");
        expect(url.searchParams.get("nights")).toBe("2");
        expect(url.searchParams.get("flag")).toBe("true");
        expect(url.searchParams.has("nested")).toBe(false);

        await expect(
          invokeHttpHandler({
            handler: handler({ method: "GET", url: `${baseUrl}/search` }),
            capabilityId: "submit_booking",
            args: {},
            taskId: "task-3",
            stepIndex: 0,
            idempotencyKey: "task-3:0",
            allowLoopback: false,
          }),
        ).rejects.toMatchObject({ code: "BLOCKED_URL" });
      },
    );
  });

  it("caps response bytes and maps timeouts", async () => {
    await withServer(
      (_request, _body, response) => {
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("x".repeat(5_000));
      },
      async (baseUrl) => {
        await expect(
          invokeHttpHandler({
            handler: handler({ url: `${baseUrl}/big`, maxResponseBytes: 1_000 }),
            capabilityId: "submit_booking",
            args: {},
            taskId: "task-4",
            stepIndex: 0,
            idempotencyKey: "task-4:0",
            allowLoopback: true,
          }),
        ).rejects.toMatchObject({ code: "RESPONSE_TOO_LARGE" });
      },
    );

    await withServer(
      (_request, _body, response) => {
        setTimeout(() => {
          response.writeHead(200, { "content-type": "text/plain" });
          response.end("late");
        }, 200);
      },
      async (baseUrl) => {
        await expect(
          invokeHttpHandler({
            handler: handler({ url: `${baseUrl}/slow` }),
            capabilityId: "submit_booking",
            args: {},
            taskId: "task-5",
            stepIndex: 0,
            idempotencyKey: "task-5:0",
            allowLoopback: true,
            timeoutMs: 30,
          }),
        ).rejects.toMatchObject({ code: "FETCH_TIMEOUT" });
      },
    );
  });

  it("connects to the checked address when DNS changes before the connection", async () => {
    const hits: string[] = [];
    await withServer(
      (request, _body, response) => {
        hits.push(request.headers.host ?? "");
        response.end("checked");
      },
      async (baseUrl) => {
        const { port } = new URL(baseUrl);
        const answers = ["127.0.0.1", "127.0.0.2"];
        const request = buildHandlerRequest({
          handler: handler({ url: `http://rebind.invalid:${port}/book` }),
          capabilityId: "submit_booking",
          args: {},
          taskId: "task-6",
          stepIndex: 0,
          idempotencyKey: "task-6:0",
        });
        const response = await sendHttpRequest(request, {
          allowLoopback: true,
          resolver: async () => [answers.shift() ?? "127.0.0.2"],
        });
        expect(response.body).toBe("checked");
        expect(answers).toEqual(["127.0.0.2"]);
        expect(hits).toEqual([`rebind.invalid:${port}`]);

        const rebound = sendHttpRequest(request, { resolver: async () => ["10.0.0.5"] });
        await expect(rebound).rejects.toMatchObject({ code: "BLOCKED_URL" });
        expect(hits).toHaveLength(1);
      },
    );
  });

  it("returns a redirect without following it", async () => {
    const paths: string[] = [];
    await withServer(
      (request, _body, response) => {
        paths.push(request.url ?? "");
        response.writeHead(302, { location: "/elsewhere" }).end();
      },
      async (baseUrl) => {
        const response = await invokeHttpHandler({
          handler: handler({ url: `${baseUrl}/book` }),
          capabilityId: "submit_booking",
          args: {},
          taskId: "task-7",
          stepIndex: 0,
          idempotencyKey: "task-7:0",
          allowLoopback: true,
        });
        expect(response.status).toBe(302);
        expect(response.headers.location).toBe("/elsewhere");
        expect(paths).toEqual(["/book"]);
      },
    );
  });
});
