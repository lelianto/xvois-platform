import { XvoisError } from "@xvois/shared";
import {
  A2A_CARD_PATH,
  A2A_JSON,
  A2A_TASK_STATES,
  A2A_VERSION,
  A2A_VERSION_HEADER,
  type A2AAgentCard,
  type A2AAgentInterface,
  type A2aMessage,
  type A2aTask,
} from "./a2a.js";
import { isRecord } from "./guards.js";

export interface A2aFetchResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface A2aFetchInit {
  method: "GET" | "POST";
  headers: Record<string, string>;
  /** Always "error": a redirect could carry the caller's key to another site. */
  redirect: "error";
  body?: string;
  signal?: AbortSignal;
}

export type A2aFetchImpl = (url: string, init: A2aFetchInit) => Promise<A2aFetchResponseLike>;

export interface A2aClientOptions {
  /** The agent's site, or the full address of its Agent Card. The endpoint comes from the card. */
  agentUrl: string;
  fetchImpl?: A2aFetchImpl;
  /**
   * Origins that may host the endpoint of a card found elsewhere, for example `https://xvois.com` for a card on
   * the seller's own domain. Never fill this from the card itself: `headers` are sent to the endpoint.
   */
  trustedEndpointOrigins?: readonly string[];
  /** Sent with every request, for example an access key. */
  headers?: Record<string, string>;
  timeoutMs?: number;
}

export interface A2aSendInput {
  /** The JSON data part, usually with an `action`. A string is sent as plain text. */
  data: Record<string, unknown> | string;
  /** Reuse it to retry the same request safely. */
  messageId?: string;
  taskId?: string;
  contextId?: string;
  returnImmediately?: boolean;
  signal?: AbortSignal;
}

export type A2aSendResult =
  | { kind: "task"; task: A2aTask }
  /** `data` is the first JSON part of the message, when it has one. */
  | { kind: "message"; message: A2aMessage; data?: unknown };

export interface A2aCallSkillInput {
  skillId: string;
  arguments?: Record<string, unknown>;
  messageId?: string;
  contextId?: string;
  signal?: AbortSignal;
}

export interface A2aClient {
  getAgentCard(signal?: AbortSignal): Promise<A2AAgentCard>;
  send(input: A2aSendInput): Promise<A2aSendResult>;
  /** Calls a skill of an XVOIS bundle and returns its task. */
  callSkill(input: A2aCallSkillInput): Promise<A2aTask>;
  getTask(id: string, signal?: AbortSignal): Promise<A2aTask>;
  cancelTask(id: string, signal?: AbortSignal): Promise<A2aTask>;
}

const DEFAULT_TIMEOUT_MS = 15_000;

function fail(message: string, details: Record<string, unknown> = {}): XvoisError {
  return new XvoisError("A2A_ERROR", message, details);
}

function isTask(value: unknown): value is A2aTask {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    isRecord(value.status) &&
    (A2A_TASK_STATES as readonly unknown[]).includes(value.status.state) &&
    (value.artifacts === undefined ||
      (Array.isArray(value.artifacts) && value.artifacts.every((item) => isRecord(item) && Array.isArray(item.parts))))
  );
}

function isMessage(value: unknown): value is A2aMessage {
  return isRecord(value) && typeof value.messageId === "string" && Array.isArray(value.parts) && value.parts.every(isRecord);
}

function isInterface(value: unknown): value is A2AAgentInterface {
  return (
    isRecord(value) &&
    typeof value.url === "string" &&
    URL.canParse(value.url) &&
    typeof value.protocolBinding === "string" &&
    typeof value.protocolVersion === "string"
  );
}

function parseCard(value: unknown): A2AAgentCard {
  if (!isRecord(value) || typeof value.name !== "string" || !Array.isArray(value.skills)) throw fail("The Agent Card is malformed.");
  if (!Array.isArray(value.supportedInterfaces) || !value.supportedInterfaces.every(isInterface)) {
    throw fail("The Agent Card has no valid supportedInterfaces. This client speaks A2A 1.0 only.");
  }
  return value as unknown as A2AAgentCard;
}

/** Picks the JSON-RPC 1.0 endpoint and refuses one that is not on the card's own origin or a trusted one. */
function pickInterface(card: A2AAgentCard, cardUrl: string, trusted: readonly string[] = []): A2AAgentInterface {
  const usable = card.supportedInterfaces.filter(
    (item) => item.protocolBinding.toUpperCase() === "JSONRPC" && /^1\.0(?:\.\d+)?$/.test(item.protocolVersion),
  );
  if (usable.length === 0) throw fail("The Agent Card offers no JSON-RPC endpoint for A2A 1.0.");
  const { origin } = new URL(cardUrl);
  const allowed = new Set([origin, ...trusted.map((item) => new URL(item).origin)]);
  const same = usable.find((item) => allowed.has(new URL(item.url).origin));
  if (!same) throw fail(`The Agent Card at ${origin} points to an endpoint on another origin. Refused.`, { cardUrl });
  return same;
}

function resolveCardUrl(agentUrl: string): string {
  if (!URL.canParse(agentUrl)) throw new XvoisError("CONFIG_ERROR", "agentUrl must be an absolute URL.");
  const url = new URL(agentUrl);
  return url.pathname.endsWith(".json") ? url.toString() : new URL(A2A_CARD_PATH, url).toString();
}

const defaultFetchImpl: A2aFetchImpl = (url, init) => globalThis.fetch(url, init);

/** A2A 1.0 JSON-RPC client. It reads the Agent Card once and then calls the endpoint the card names. */
export function createA2aClient(options: A2aClientOptions): A2aClient {
  const fetchImpl = options.fetchImpl ?? defaultFetchImpl;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cardUrl = resolveCardUrl(options.agentUrl);
  let endpoint: A2AAgentInterface | undefined;
  let requestId = 1;

  /** Runs one request, reading the body included, within the timeout. */
  async function request(
    url: string,
    init: Omit<A2aFetchInit, "redirect" | "signal">,
    signal?: AbortSignal,
  ): Promise<{ ok: boolean; status: number; body: unknown }> {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(url, {
        ...init,
        headers: { ...options.headers, ...init.headers },
        redirect: "error",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (timeout.aborted || signal?.aborted) throw error;
      }
      return { ok: response.ok, status: response.status, body };
    } catch (error) {
      if (signal?.aborted) throw fail("The A2A request was cancelled.");
      if (timeout.aborted) throw fail(`The A2A request timed out after ${timeoutMs}ms.`);
      throw fail(`The A2A request failed: ${error instanceof Error ? error.message : "unknown error"}`);
    }
  }

  async function getAgentCard(signal?: AbortSignal): Promise<A2AAgentCard> {
    const response = await request(cardUrl, { method: "GET", headers: { accept: A2A_JSON } }, signal);
    if (!response.ok) throw fail(`The Agent Card request returned HTTP ${response.status}.`, { httpStatus: response.status });
    return parseCard(response.body);
  }

  async function rpc(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    endpoint ??= pickInterface(await getAgentCard(signal), cardUrl, options.trustedEndpointOrigins);
    const id = requestId++;
    const { ok, status, body } = await request(
      endpoint.url,
      {
        method: "POST",
        headers: { accept: A2A_JSON, "content-type": A2A_JSON, [A2A_VERSION_HEADER]: A2A_VERSION },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params: { ...(endpoint.tenant ? { tenant: endpoint.tenant } : {}), ...params },
        }),
      },
      signal,
    );
    if (isRecord(body) && isRecord(body.error)) {
      const { code, message, data } = body.error;
      const info = Array.isArray(data) ? data.find((item) => isRecord(item) && typeof item.reason === "string") : undefined;
      throw fail(`A2A ${method} failed [${String(code)}]: ${typeof message === "string" ? message : "no message"}`, {
        rpcCode: code,
        httpStatus: status,
        ...(info ? { reason: info.reason } : {}),
      });
    }
    if (!ok) throw fail(`The A2A endpoint returned HTTP ${status} for ${method}.`, { httpStatus: status });
    if (!isRecord(body) || body.jsonrpc !== "2.0" || body.id !== id || !("result" in body)) {
      throw fail(`A2A ${method} returned an invalid JSON-RPC response.`);
    }
    return body.result;
  }

  async function send(input: A2aSendInput): Promise<A2aSendResult> {
    const message = {
      messageId: input.messageId ?? crypto.randomUUID(),
      role: "ROLE_USER",
      parts: [typeof input.data === "string" ? { text: input.data, mediaType: "text/plain" } : { data: input.data, mediaType: A2A_JSON }],
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.contextId ? { contextId: input.contextId } : {}),
    };
    const configuration = input.returnImmediately === undefined ? {} : { configuration: { returnImmediately: input.returnImmediately } };
    const result = await rpc("SendMessage", { message, ...configuration }, input.signal);
    if (isRecord(result) && isTask(result.task)) return { kind: "task", task: result.task };
    if (isRecord(result) && isMessage(result.message)) {
      const part = result.message.parts.find((item) => item.data !== undefined);
      return { kind: "message", message: result.message, ...(part ? { data: part.data } : {}) };
    }
    throw fail("A2A SendMessage returned neither a task nor a message.");
  }

  async function taskCall(method: "GetTask" | "CancelTask", id: string, signal?: AbortSignal): Promise<A2aTask> {
    if (!id.trim()) throw new XvoisError("CONFIG_ERROR", "A task id is required.");
    const result = await rpc(method, { id }, signal);
    if (!isTask(result)) throw fail(`A2A ${method} did not return a task.`);
    return result;
  }

  return {
    getAgentCard,
    send,
    async callSkill({ skillId, arguments: args = {}, ...rest }) {
      if (!skillId.trim()) throw new XvoisError("CONFIG_ERROR", "A skillId is required.");
      const result = await send({ ...rest, data: { action: skillId, arguments: args } });
      if (result.kind !== "task") throw fail(`Skill "${skillId}" did not return a task.`);
      return result.task;
    },
    getTask: (id, signal) => taskCall("GetTask", id, signal),
    cancelTask: (id, signal) => taskCall("CancelTask", id, signal),
  };
}
