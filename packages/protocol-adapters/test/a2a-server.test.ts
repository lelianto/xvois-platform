import { describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage, makeCapability, type CapabilityDefinition } from "@xvois/compiler";
import {
  buildA2aAgentCard,
  createSkillActions,
  handleA2aRequest,
  type A2aJsonRpcResponse,
  type A2aRequestInput,
  type A2aSkillInvoker,
  type A2aTask,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Tours</title></head><body><h1>Tours</h1><p>Daily tours at 10:00.</p>
<a href="/tours">Tours</a><form action="/book" method="post"><input name="name"></form></body></html>`;
const HEADERS = { "Content-Type": "application/json", "A2A-Version": "1.0" };

function apiCapability(): CapabilityDefinition {
  return makeCapability(
    {
      id: "api_list_tours",
      name: "List public tours",
      description: "GET /api/tours from OpenAPI.",
      inputSchema: { type: "object", properties: { limit: { type: "integer" } }, required: ["limit"], additionalProperties: false },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url: "https://tours.example/api/tours", method: "GET" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [{ type: "source", url: "https://tours.example/openapi.json", note: "Observed.", observedAt: NOW }],
      source: { adapter: "openapi", url: "https://tours.example/openapi.json" },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url: "https://tours.example/api/tours", method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Probe GET." },
    },
    NOW,
  );
}

const discovered = discoverCapabilities([extractPage(HTML, "https://tours.example/")], NOW).capabilities;
const bundle = buildAgentBundle({
  site: { url: "https://tours.example/", title: "Tours" },
  capabilities: [...discovered, apiCapability()],
  publishable: (capability) => capability.invocation.kind !== "site_action",
  generatedAt: NOW,
});

function setup(
  invoke: A2aSkillInvoker = async () => ({ ok: true, answer: "Tours at 10:00", sourceUrl: "https://tours.example/api/tours" }),
) {
  const calls: Array<{ capabilityId: string; args: unknown }> = [];
  let count = 0;
  const actions = createSkillActions({
    bundle,
    invoke: (input) => {
      calls.push({ capabilityId: input.capabilityId, args: input.args });
      return invoke(input);
    },
    now: () => NOW,
    idGenerator: () => `task-${++count}`,
    maxTasks: 3,
  });
  const request = (body: unknown, headers: A2aRequestInput["headers"] = HEADERS) => handleA2aRequest({ body, headers, actions });
  const rpc = async (method: string, params?: unknown) => (await request({ jsonrpc: "2.0", id: 1, method, params })).body;
  const sendMessage = (message: Record<string, unknown>, rest: Record<string, unknown> = {}) =>
    rpc("SendMessage", { message: { messageId: "m1", role: "ROLE_USER", ...message }, ...rest });
  const send = (data: unknown, message: Record<string, unknown> = {}) => sendMessage({ parts: [{ data }], ...message });
  return { actions, calls, request, rpc, send, sendMessage };
}

function taskOf(response: A2aJsonRpcResponse | null): A2aTask {
  const task = (response?.result as { task?: A2aTask } | undefined)?.task;
  if (!task) throw new Error(`expected a task, got ${JSON.stringify(response)}`);
  return task;
}

const CALL = { action: "api_list_tours", arguments: { limit: 2 } };

describe("A2A 1.0 protocol core", () => {
  it("runs a published skill, returns a 1.0 task, and reads it back", async () => {
    const { calls, rpc, send } = setup();
    const response = await send(CALL, { contextId: "ctx-1" });
    const task = taskOf(response);
    expect(task).toEqual({
      id: "task-1",
      contextId: "ctx-1",
      status: {
        state: "TASK_STATE_COMPLETED",
        timestamp: NOW,
        message: {
          messageId: "task-1-status",
          role: "ROLE_AGENT",
          taskId: "task-1",
          contextId: "ctx-1",
          parts: [{ text: "List public tours: done.", mediaType: "text/plain" }],
        },
      },
      artifacts: [{ artifactId: "answer", name: "List public tours", parts: [{ text: "Tours at 10:00", mediaType: "text/plain" }] }],
      metadata: { xvois: { capabilityId: "api_list_tours", sourceUrl: "https://tours.example/api/tours" } },
    });
    expect(calls).toEqual([{ capabilityId: "api_list_tours", args: { limit: 2 } }]);
    expect((await rpc("GetTask", { id: "task-1" }))?.result).toEqual(task);
    expect((await rpc("CancelTask", { id: "task-1" }))?.error?.code).toBe(-32002);
  });

  it("accepts raw text, Headers objects, and a patch version", async () => {
    const { request } = setup();
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: "a",
      method: "SendMessage",
      params: { message: { messageId: "m1", role: "ROLE_USER", parts: [{ data: CALL }] } },
    });
    const headers = new Headers({ "content-type": "application/json; charset=utf-8", "a2a-version": "1.0.1" });
    expect(await request(body, headers)).toMatchObject({ status: 200, body: { id: "a", result: { task: { id: "task-1" } } } });
  });

  it("reports malformed requests with the right code and echoes the id when it can", async () => {
    const { calls, request, rpc, sendMessage, send } = setup();
    expect(await request("{nope")).toMatchObject({ status: 200, body: { id: null, error: { code: -32700 } } });
    expect(await request("")).toMatchObject({ body: { error: { code: -32700 } } });
    expect(await request(" ".repeat(64_001))).toMatchObject({ status: 413, body: { error: { code: -32600 } } });
    for (const body of [
      null,
      [],
      "[]",
      5,
      {},
      { jsonrpc: "1.0", id: 1, method: "GetTask" },
      { jsonrpc: "2.0", id: {}, method: "GetTask" },
    ]) {
      expect((await request(body)).body?.error?.code).toBe(-32600);
    }
    expect((await request({ id: 7, method: "GetTask" })).body?.id).toBe(7);
    expect(await request({ jsonrpc: "2.0", method: "SendMessage", params: {} })).toEqual({ status: 204, body: null });

    expect((await rpc("Nope"))?.error?.code).toBe(-32601);
    for (const params of [undefined, null, [], {}, { id: "" }, { id: 5 }, { id: "x".repeat(201) }, { id: "a", tenant: "t" }]) {
      expect((await rpc("GetTask", params))?.error?.code).toBe(-32602);
    }
    for (const message of [
      {},
      { parts: [] },
      { parts: [{ data: CALL }, { data: CALL }] },
      { parts: ["x"] },
      { parts: [{ data: CALL }], role: "user" },
      { parts: [{ data: CALL }], messageId: "" },
      { parts: [{ data: CALL }], messageId: 4 },
      { parts: [{ data: CALL }], taskId: 4 },
      { parts: [{ data: CALL }], contextId: "" },
    ]) {
      expect((await sendMessage(message))?.error?.code).toBe(-32602);
    }
    for (const data of [{}, { action: 3 }, { action: "api_list_tours", arguments: "x" }, { action: "api_list_tours", args: {} }]) {
      expect((await send(data))?.error?.code).toBe(-32602);
    }
    expect((await sendMessage({ parts: [{ data: CALL }] }, { configuration: "x" }))?.error?.code).toBe(-32602);
    expect(calls).toEqual([]);
  });

  it("refuses a missing or different protocol version", async () => {
    const { calls, request } = setup();
    for (const version of [undefined, "", "0.3", "1.1", "2.0", "1.0, 0.3"]) {
      const result = await request(
        { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "a" } },
        { ...HEADERS, "A2A-Version": version },
      );
      expect(result.body?.error).toMatchObject({ code: -32009, data: [{ reason: "VERSION_NOT_SUPPORTED" }] });
    }
    expect(calls).toEqual([]);
  });

  it("refuses a wrong content type on the request and on the part", async () => {
    const { calls, request, sendMessage } = setup();
    for (const type of [undefined, "text/plain", "application/jsonp"]) {
      expect(await request("{}", { ...HEADERS, "Content-Type": type })).toMatchObject({ status: 415, body: { error: { code: -32005 } } });
    }
    for (const part of [
      { text: "hello" },
      { data: "text" },
      { data: [] },
      { raw: "aGk=" },
      { url: "https://x.example/a" },
      { data: CALL, text: "and text" },
      { data: CALL, mediaType: "text/plain" },
    ]) {
      expect((await sendMessage({ parts: [part] }))?.error?.code).toBe(-32005);
    }
    expect(calls).toEqual([]);
  });

  it("refuses unknown, held-back, and non-read actions, old methods, and unsupported features", async () => {
    const { calls, rpc, send, sendMessage } = setup();
    expect((await send({ action: "missing" }))?.error).toMatchObject({ code: -32602, message: 'Unknown action: "missing".' });
    expect((await send({ action: "toString" }))?.error?.code).toBe(-32602);
    expect((await send({ action: bundle.heldBack[0]?.id }))?.error?.message).toMatch(/held back/);
    const navigate = bundle.capabilities.find((item) => item.invocation.kind === "navigate");
    expect((await send({ action: navigate?.id }))?.error?.message).toMatch(/unsupported kind "navigate"/);
    for (const method of ["message/send", "tasks/send", "tasks/get", "tasks/cancel"]) {
      expect((await rpc(method, {}))?.error?.code).toBe(-32601);
    }
    for (const method of ["ListTasks", "SendStreamingMessage", "SubscribeToTask", "GetExtendedAgentCard"]) {
      expect((await rpc(method, {}))?.error?.code).toBe(-32004);
    }
    expect((await rpc("CreateTaskPushNotificationConfig", {}))?.error?.code).toBe(-32003);
    const push = { configuration: { taskPushNotificationConfig: { url: "https://x.example" } } };
    expect((await sendMessage({ parts: [{ data: CALL }] }, push))?.error?.code).toBe(-32003);
    expect(calls).toEqual([]);
  });

  it("answers a repeated messageId once, even at the same time, and refuses changed content", async () => {
    const { calls, send } = setup(async () => {
      await new Promise((done) => setTimeout(done, 5));
      return { ok: true, answer: "ok" };
    });
    const results = await Promise.all([send(CALL), send(CALL), send(CALL)]);
    expect(new Set(results.map((item) => taskOf(item).id)).size).toBe(1);
    expect(calls).toHaveLength(1);
    expect((await send({ ...CALL, arguments: { limit: 3 } }))?.error).toMatchObject({
      code: -32602,
      data: [{ reason: "MESSAGE_ID_REUSED" }],
    });
    expect(calls).toHaveLength(1);
  });

  it("handles unknown and finished tasks, and forgets the oldest ones", async () => {
    const { rpc, send } = setup();
    expect((await rpc("GetTask", { id: "none" }))?.error?.code).toBe(-32001);
    expect((await rpc("CancelTask", { id: "none" }))?.error?.code).toBe(-32001);
    expect((await send(CALL, { taskId: "none" }))?.error?.code).toBe(-32001);
    for (const messageId of ["a", "b", "c", "d"]) await send(CALL, { messageId });
    expect((await send(CALL, { taskId: "task-4" }))?.error?.code).toBe(-32004);
    expect((await rpc("GetTask", { id: "task-1" }))?.error?.code).toBe(-32001);
    expect((await rpc("GetTask", { id: "task-2" }))?.result).toBeTruthy();
  });

  it("reports a failed skill as a failed task and hides unexpected errors", async () => {
    const failing = setup(async () => ({ ok: false, error: { code: "API_LOAD_FAILED", message: "Upstream down." } }));
    const task = taskOf(await failing.send(CALL));
    expect(task.status.state).toBe("TASK_STATE_FAILED");
    expect(task.artifacts).toBeUndefined();
    expect(task.metadata).toMatchObject({ xvois: { error: { code: "API_LOAD_FAILED", message: "Upstream down." } } });

    const seen: unknown[] = [];
    const secret = new Error("db password is hunter2");
    const result = await handleA2aRequest({
      body: { jsonrpc: "2.0", id: 1, method: "GetTask", params: { id: "a" } },
      headers: HEADERS,
      actions: { ...failing.actions, getTask: () => Promise.reject(secret) },
      onError: (error) => seen.push(error),
    });
    expect(result.body?.error).toEqual({ code: -32603, message: "Internal error." });
    expect(seen).toEqual([secret]);
  });
});

describe("A2A 1.0 Agent Card", () => {
  it("lists runnable read skills only, with a usable example and the endpoint", () => {
    const card = buildA2aAgentCard(bundle);
    expect(card.supportedInterfaces).toEqual([{ url: "https://tours.example/a2a", protocolBinding: "JSONRPC", protocolVersion: "1.0" }]);
    expect(card.skills.map((skill) => skill.id).sort()).toEqual(["api_list_tours", "read_site_overview"]);
    expect(card.skills.find((skill) => skill.id === "api_list_tours")?.examples).toEqual([
      '{"action":"api_list_tours","arguments":{"limit":"<limit>"}}',
    ]);
    expect(card).not.toHaveProperty("url");
    expect(card).not.toHaveProperty("securitySchemes");
  });
});
