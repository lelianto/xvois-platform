import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SendMessageRequest, TaskState } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { describe, expect, it } from "vitest";
import { buildAgentBundle } from "@xvois/compiler";
import { buildOawArtifacts, createA2aClient } from "@xvois/protocol-adapters";
import { verifyCapability } from "@xvois/trust";
import { startRuntimeServer } from "../src/serve.js";
import { publicApiCapability } from "./fixture-utils.js";

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  return typeof address === "object" && address ? address.port : 0;
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolveClose, rejectClose) => {
    server.close((error) => (error ? rejectClose(error) : resolveClose()));
  });
}

async function setupA2aRuntime(options: Parameters<typeof startRuntimeServer>[1] = {}) {
  let hits = 0;
  const target = createServer((request, response) => {
    hits += 1;
    if ((request.url ?? "").startsWith("/other")) {
      response.writeHead(403, { "content-type": "text/plain" });
      response.end("forbidden");
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ items: ["harbor"], url: request.url }));
  });
  const targetPort = await listen(target);
  const apiUrl = `http://127.0.0.1:${targetPort}/public`;
  const candidate = publicApiCapability(apiUrl);
  const verified = await verifyCapability(
    candidate,
    async () => ({ passed: true, note: "Probe passed.", url: apiUrl }),
    "2026-01-01T00:00:00.000Z",
  );
  const bundle = buildAgentBundle({
    site: { url: `http://127.0.0.1:${targetPort}/`, title: "Local API" },
    capabilities: [verified.capability],
    publishable: (capability) => capability.status === "verified",
    generatedAt: "2026-01-01T00:00:00.000Z",
  });
  const files = buildOawArtifacts(bundle).files;
  const directory = await mkdtemp(join(tmpdir(), "xvois-serve-a2a-"));
  for (const [relative, content] of Object.entries(files)) {
    const filePath = join(directory, relative);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }
  const runtime = await startRuntimeServer(directory, { port: 0, allowLoopback: true, log: () => {}, ...options });
  return {
    runtime,
    apiUrl,
    hits: () => hits,
    cleanup: async () => {
      await runtime.close();
      await close(target);
      await rm(directory, { recursive: true, force: true });
    },
  };
}

const JSON_HEADERS = { "content-type": "application/json", "a2a-version": "1.0" };

function skillRequest(messageId: string, data: Record<string, unknown>, id = 1) {
  return JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "SendMessage",
    params: { message: { messageId, role: "ROLE_USER", parts: [{ data, mediaType: "application/json" }] } },
  });
}

describe("runtime server A2A endpoint", () => {
  it("lets the official SDK read the card, call a published skill, and read the task back", async () => {
    const fixture = await setupA2aRuntime();
    try {
      const client = await new ClientFactory().createFromUrl(fixture.runtime.url);
      const task = await client.sendMessage(
        SendMessageRequest.fromJSON({
          message: {
            messageId: "sdk-1",
            role: "ROLE_USER",
            parts: [{ data: { action: "api_list_public", arguments: { limit: 3 } }, mediaType: "application/json" }],
          },
        }),
      );
      if (!("status" in task)) throw new Error("expected a task");
      expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
      const content = task.artifacts[0]?.parts[0]?.content;
      expect(content?.$case).toBe("text");
      expect(content?.value).toContain('"harbor"');
      expect(content?.value).toContain("limit=3");
      expect((await client.getTask({ tenant: "", id: task.id })).id).toBe(task.id);
    } finally {
      await fixture.cleanup();
    }
  });

  it("publishes a card for the address the caller used and completes a call from the XVOIS client", async () => {
    const fixture = await setupA2aRuntime({ authToken: "a2a-secret" });
    try {
      const localhost = fixture.runtime.url.replace("127.0.0.1", "localhost");
      const cardResponse = await fetch(`${localhost}.well-known/agent-card.json`);
      expect(cardResponse.headers.get("access-control-allow-origin")).toBe("*");
      const card = (await cardResponse.json()) as Record<string, unknown>;
      expect(card.supportedInterfaces).toEqual([{ url: `${localhost}a2a`, protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
      expect(card.securityRequirements).toEqual([{ schemes: { bearer: { list: [] } } }]);

      const client = createA2aClient({ agentUrl: fixture.runtime.url, headers: { authorization: "Bearer a2a-secret" } });
      const task = await client.callSkill({ skillId: "api_list_public", arguments: { limit: 2 } });
      expect(task.status.state).toBe("TASK_STATE_COMPLETED");
      expect(task.artifacts?.[0]?.parts[0]).toMatchObject({ text: expect.stringContaining("limit=2") });
    } finally {
      await fixture.cleanup();
    }
  });

  it("answers a repeated messageId from the first run and refuses it for other content", async () => {
    const fixture = await setupA2aRuntime();
    try {
      const send = async (body: string) =>
        (await (await fetch(`${fixture.runtime.url}a2a`, { method: "POST", headers: JSON_HEADERS, body })).json()) as {
          result?: { task: { id: string } };
          error?: { code: number };
        };
      const data = { action: "api_list_public", arguments: { limit: 1 } };
      const [first, second] = await Promise.all([send(skillRequest("same", data)), send(skillRequest("same", data, 2))]);
      expect(first?.result?.task.id).toBeTruthy();
      expect(second?.result?.task.id).toBe(first?.result?.task.id);
      expect(fixture.hits()).toBe(1);
      expect((await send(skillRequest("same", { ...data, arguments: { limit: 9 } }))).error?.code).toBe(-32602);
    } finally {
      await fixture.cleanup();
    }
  });

  it("rejects bad bodies, versions, content types, cross-origin, unauthorized, and disabled endpoints", async () => {
    const fixture = await setupA2aRuntime({ authToken: "a2a-secret" });
    try {
      const url = `${fixture.runtime.url}a2a`;
      const authorized = { ...JSON_HEADERS, authorization: "Bearer a2a-secret" };
      const post = async (headers: Record<string, string>, body: string) => {
        const response = await fetch(url, { method: "POST", headers, body });
        const parsed = (await response.json()) as { error: unknown };
        return { status: response.status, error: parsed.error };
      };
      expect(await post(JSON_HEADERS, "{}")).toEqual({ status: 401, error: "UNAUTHORIZED" });
      expect(await post(authorized, "{not json")).toMatchObject({ error: { code: -32700 } });
      const body = skillRequest("m1", { action: "api_list_public" });
      expect(await post({ ...authorized, "a2a-version": "0.3" }, body)).toMatchObject({ error: { code: -32009 } });
      expect(await post({ ...authorized, "content-type": "text/plain" }, body)).toMatchObject({ status: 415, error: { code: -32005 } });
      expect(await post(authorized, " ".repeat(64_001))).toMatchObject({ status: 413 });
      expect(await post({ ...authorized, origin: "https://evil.example" }, body)).toEqual({ status: 403, error: "FORBIDDEN_ORIGIN" });
    } finally {
      await fixture.cleanup();
    }

    const disabled = await setupA2aRuntime({ a2a: false });
    try {
      expect((await fetch(`${disabled.runtime.url}.well-known/agent-card.json`)).status).toBe(404);
      const post = await fetch(`${disabled.runtime.url}a2a`, { method: "POST", headers: JSON_HEADERS, body: "{}" });
      expect(post.status).toBe(404);
    } finally {
      await disabled.cleanup();
    }
  });
});
