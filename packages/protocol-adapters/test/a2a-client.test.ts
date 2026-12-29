import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AgentCard, Message, Role, Task, TaskState } from "@a2a-js/sdk";
import { AgentEvent, DefaultRequestHandler, InMemoryTaskStore, JsonRpcTransportHandler, ServerCallContext } from "@a2a-js/sdk/server";
import { describe, expect, it } from "vitest";
import { createA2aClient, type A2aFetchInit } from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const CARD_URL = "https://tours.example/.well-known/agent-card.json";

function card(endpoint = "https://tours.example/a2a", overrides: Record<string, unknown> = {}) {
  return {
    name: "tours_example",
    description: "Tours agent.",
    version: "0.2.0",
    supportedInterfaces: [{ url: endpoint, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json", "text/plain"],
    skills: [{ id: "api_list_tours", name: "List public tours", description: "Lists tours.", tags: ["openapi"] }],
    ...overrides,
  };
}

const TASK = {
  id: "task-9",
  contextId: "ctx-1",
  status: { state: "TASK_STATE_COMPLETED", timestamp: NOW },
  artifacts: [{ artifactId: "artifact-1", name: "List public tours", parts: [{ text: "[]", mediaType: "text/plain" }] }],
};

type Sent = { id: number; method: string; params: Record<string, unknown> };

function stub(respond: (request: Sent) => { status?: number; body: unknown }, agentCard: unknown = card()) {
  const requests: Array<{ url: string; init: A2aFetchInit }> = [];
  const fetchImpl = async (url: string, init: A2aFetchInit) => {
    requests.push({ url, init });
    if (init.method === "GET") return { ok: true, status: 200, json: async () => agentCard };
    const { status = 200, body } = respond(JSON.parse(init.body ?? "{}") as Sent);
    return { ok: status < 400, status, json: async () => body };
  };
  return { requests, fetchImpl };
}

const reply = (result: unknown) => (request: Sent) => ({ body: { jsonrpc: "2.0", id: request.id, result } });

describe("A2A 1.0 client", () => {
  it("reads a 1.0 card and completes calls against a server built with the official SDK", async () => {
    const http = createServer();
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    const origin = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const agentCard = AgentCard.fromJSON(card(`${origin}/rpc`));
    const handler = new JsonRpcTransportHandler(
      new DefaultRequestHandler(agentCard, new InMemoryTaskStore(), {
        async execute(context, bus) {
          const content = context.userMessage.parts[0]?.content;
          const data = content?.$case === "data" ? (content.value as Record<string, unknown>) : {};
          if (data.action === "say_hello") {
            bus.publish(
              AgentEvent.message(
                Message.fromJSON({
                  messageId: "reply-1",
                  role: "ROLE_AGENT",
                  parts: [{ data: { hello: data.name }, mediaType: "application/json" }],
                }),
              ),
            );
          } else {
            bus.publish(AgentEvent.task(Task.fromJSON({ ...TASK, id: context.taskId, contextId: context.contextId })));
          }
          bus.finished();
        },
        async cancelTask() {},
      }),
    );
    const versions: unknown[] = [];
    http.on("request", async (request, response) => {
      response.setHeader("content-type", "application/json");
      if (request.method === "GET") {
        response.end(JSON.stringify(AgentCard.toJSON(agentCard)));
        return;
      }
      let body = "";
      for await (const chunk of request) body += chunk;
      versions.push(request.headers["a2a-version"]);
      response.end(JSON.stringify(await handler.handle(body, new ServerCallContext({ requestedVersion: "1.0" }))));
    });
    try {
      const client = createA2aClient({ agentUrl: origin });
      expect((await client.getAgentCard()).supportedInterfaces[0]?.url).toBe(`${origin}/rpc`);
      const task = await client.callSkill({ skillId: "api_list_tours", arguments: { limit: 2 } });
      expect(task.status.state).toBe("TASK_STATE_COMPLETED");
      expect((await client.getTask(task.id)).id).toBe(task.id);
      const answer = await client.send({ data: { action: "say_hello", name: "Ada" } });
      expect(answer).toMatchObject({ kind: "message", data: { hello: "Ada" } });
      await expect(client.cancelTask(task.id)).rejects.toMatchObject({ code: "A2A_ERROR", details: { rpcCode: -32002 } });
      expect(new Set(versions)).toEqual(new Set(["1.0"]));
      expect([Role.ROLE_USER, TaskState.TASK_STATE_COMPLETED]).toEqual([1, 3]);
    } finally {
      await new Promise((done) => http.close(done));
    }
  });

  it("sends the 1.0 message shape and never follows redirects", async () => {
    const { requests, fetchImpl } = stub(reply({ task: TASK }));
    const client = createA2aClient({ agentUrl: "https://tours.example/", fetchImpl, headers: { "X-Agent-Key": "k" } });
    const result = await client.send({
      data: { action: "place_order", offerId: "o1" },
      messageId: "order-1",
      taskId: "task-9",
      contextId: "ctx-1",
      returnImmediately: true,
    });
    expect(result).toEqual({ kind: "task", task: TASK });
    expect(requests.map((item) => item.url)).toEqual([CARD_URL, "https://tours.example/a2a"]);
    expect(requests.every((item) => item.init.redirect === "error")).toBe(true);
    expect(requests[1]?.init.headers).toMatchObject({ "a2a-version": "1.0", "content-type": "application/json", "X-Agent-Key": "k" });
    expect(JSON.parse(requests[1]?.init.body ?? "{}")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: {
        message: {
          messageId: "order-1",
          role: "ROLE_USER",
          taskId: "task-9",
          contextId: "ctx-1",
          parts: [{ data: { action: "place_order", offerId: "o1" }, mediaType: "application/json" }],
        },
        configuration: { returnImmediately: true },
      },
    });
  });

  it("refuses a card whose endpoint is on another origin, before sending any credential there", async () => {
    for (const endpoint of ["https://evil.example/a2a", "http://tours.example/a2a", "https://tours.example:8443/a2a"]) {
      const { requests, fetchImpl } = stub(reply({ task: TASK }), card(endpoint));
      const client = createA2aClient({ agentUrl: CARD_URL, fetchImpl, headers: { "X-Agent-Key": "secret" } });
      await expect(client.callSkill({ skillId: "api_list_tours" })).rejects.toMatchObject({
        code: "A2A_ERROR",
        message: expect.stringMatching(/another origin/i),
      });
      expect(requests.map((item) => item.url)).toEqual([CARD_URL]);
    }
  });

  it("refuses 0.3 cards, malformed cards, and cards without a JSON-RPC 1.0 interface", async () => {
    const cards = [
      { name: "old", description: "", url: "https://tours.example/a2a", protocolVersion: "0.3.0", skills: [] },
      { name: "x" },
      card("https://tours.example/a2a", { supportedInterfaces: [] }),
      card("https://tours.example/a2a", {
        supportedInterfaces: [{ url: "https://tours.example/a2a", protocolBinding: "GRPC", protocolVersion: "1.0" }],
      }),
    ];
    for (const agentCard of cards) {
      const client = createA2aClient({ agentUrl: CARD_URL, fetchImpl: stub(reply({}), agentCard).fetchImpl });
      await expect(client.callSkill({ skillId: "x" })).rejects.toMatchObject({ code: "A2A_ERROR" });
    }
  });

  it("maps RPC, HTTP, shape, and timeout failures to A2A_ERROR", async () => {
    const run = (respond: Parameters<typeof stub>[0]) =>
      createA2aClient({ agentUrl: CARD_URL, fetchImpl: stub(respond).fetchImpl }).callSkill({ skillId: "x" });
    const rpcError = {
      code: -32602,
      message: "Bad skill",
      data: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "UNKNOWN_ACTION", domain: "xvois.com" }],
    };
    await expect(run((request) => ({ body: { jsonrpc: "2.0", id: request.id, error: rpcError } }))).rejects.toMatchObject({
      code: "A2A_ERROR",
      message: expect.stringContaining("Bad skill"),
      details: { rpcCode: -32602, reason: "UNKNOWN_ACTION" },
    });
    await expect(run(() => ({ status: 401, body: { jsonrpc: "2.0", id: null, error: rpcError } }))).rejects.toMatchObject({
      message: expect.stringContaining("Bad skill"),
      details: { httpStatus: 401 },
    });
    await expect(run(() => ({ status: 503, body: {} }))).rejects.toMatchObject({ message: expect.stringContaining("503") });
    await expect(run(() => ({ body: { jsonrpc: "2.0", id: 999, result: { task: TASK } } }))).rejects.toMatchObject({ code: "A2A_ERROR" });
    await expect(run(reply({ ...TASK, kind: "task" }))).rejects.toMatchObject({ code: "A2A_ERROR" });
    await expect(run(reply({ task: { ...TASK, status: { state: "completed" } } }))).rejects.toMatchObject({ code: "A2A_ERROR" });

    const hanging = createA2aClient({
      agentUrl: CARD_URL,
      timeoutMs: 30,
      fetchImpl: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
    });
    await expect(hanging.getAgentCard()).rejects.toMatchObject({ code: "A2A_ERROR", message: expect.stringMatching(/timed out/i) });
  });
});
