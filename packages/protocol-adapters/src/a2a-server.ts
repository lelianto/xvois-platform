import type { z } from "zod";
import { A2A_ERROR, A2A_JSON, A2A_VERSION_HEADER, type A2aMessage, type A2AAgentSkill, type A2aTask } from "./a2a.js";
import { isRecord } from "./guards.js";

/** An error the caller may see. Anything else thrown by an action becomes a plain "Internal error". */
export class A2aRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    /** Stable upper-case reason, sent as `google.rpc.ErrorInfo`. */
    readonly reason?: string,
    /** JSON-RPC errors use HTTP 200 unless the failure belongs to HTTP itself (401, 413, 415, 429). */
    readonly httpStatus = 200,
  ) {
    super(message);
    this.name = "A2aRpcError";
  }
}

export const taskNotFound = () => new A2aRpcError(A2A_ERROR.taskNotFound, "Task not found.", "TASK_NOT_FOUND");
const invalid = (message: string, reason: string) => new A2aRpcError(A2A_ERROR.invalidParams, message, reason);

/** What an action may know about the request around it. */
export interface A2aCallContext {
  /** Case-insensitive request header lookup. */
  header(name: string): string | undefined;
  signal?: AbortSignal;
}

export interface A2aCall extends A2aCallContext {
  messageId: string;
  /** Set for every action with `needsTask`, never for the others. */
  taskId?: string;
  contextId?: string;
}

/** `data` is returned to the caller as an agent message with one JSON part, after a text part when `text` is set. */
export type A2aActionResult = { data: Record<string, unknown>; text?: string } | { task: A2aTask };

/** One value of `action` in the message's data part. Build it with `defineA2aAction`. */
export interface A2aAction extends A2AAgentSkill {
  /** The message must name an existing task in `taskId`. */
  needsTask: boolean;
  run(fields: Record<string, unknown>, call: A2aCall): Promise<A2aActionResult>;
}

/** Everything the protocol core needs from the business side. */
export interface A2aActionSet {
  actions: A2aAction[];
  /** Throws `taskNotFound()` when the caller may not see the task. */
  getTask(id: string, context: A2aCallContext): Promise<A2aTask>;
  cancelTask(id: string, context: A2aCallContext): Promise<A2aTask>;
  /** Turns a plain text message into a data part, for example a question. Without it, plain text is refused. */
  fromText?(text: string): Record<string, unknown>;
  /** Explains why a known id cannot run, for example because it is held back. */
  explainUnknown?(id: string): string | undefined;
}

/** Binds an action to a schema for its fields, so `run` only ever sees checked input. */
export function defineA2aAction<S extends z.ZodType>(
  definition: A2AAgentSkill & {
    needsTask?: boolean;
    input: S;
    run(input: z.output<S>, call: A2aCall): Promise<A2aActionResult>;
  },
): A2aAction {
  const { input, run, needsTask = false, ...skill } = definition;
  return {
    ...skill,
    needsTask,
    async run(fields, call) {
      const parsed = input.safeParse(fields);
      if (!parsed.success) {
        const issues = parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".") || "data"}: ${issue.message}`);
        throw invalid(`Invalid fields for "${skill.id}". ${issues.join("; ")}`, "INVALID_FIELDS");
      }
      return await run(parsed.data, call);
    },
  };
}

/** The part of an action that belongs in an Agent Card. */
export function toAgentSkills(actions: A2aAction[]): A2AAgentSkill[] {
  return actions.map(({ id, name, description, tags, examples }) => ({
    id,
    name,
    description,
    tags,
    ...(examples ? { examples } : {}),
  }));
}

export type A2aRequestHeaders = Headers | Record<string, string | string[] | undefined>;

export interface A2aRequestInput {
  /** The raw request text, or a value that is already parsed. Raw text lets the core report bad JSON and size. */
  body: unknown;
  headers: A2aRequestHeaders;
  actions: A2aActionSet;
  signal?: AbortSignal;
  /** Limit for a raw text body, in characters. Default 64,000. */
  maxBodyLength?: number;
  /** Receives unexpected errors, which the caller only sees as "Internal error". */
  onError?: (error: unknown) => void;
}

export interface A2aJsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown[] };
}

/** `body` is null for a notification, which gets HTTP 204. */
export interface A2aHttpResult {
  status: number;
  body: A2aJsonRpcResponse | null;
}

const PUSH_METHODS = new Set([
  "CreateTaskPushNotificationConfig",
  "GetTaskPushNotificationConfig",
  "ListTaskPushNotificationConfigs",
  "DeleteTaskPushNotificationConfig",
]);
const UNAVAILABLE_METHODS = new Set(["ListTasks", "SendStreamingMessage", "SubscribeToTask", "GetExtendedAgentCard"]);

function isId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= 200;
}

function safeLabel(value: string): string {
  return value.replace(/[^A-Za-z0-9_./-]/g, "?").slice(0, 64);
}

function isJsonType(value: string): boolean {
  return value.split(";")[0]?.trim().toLowerCase() === A2A_JSON;
}

function headerLookup(headers: A2aRequestHeaders): (name: string) => string | undefined {
  if (headers instanceof Headers) return (name) => headers.get(name) ?? undefined;
  const values = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
  return (name) => {
    const value = values.get(name.toLowerCase());
    return Array.isArray(value) ? value.join(", ") : value;
  };
}

interface ParsedMessage {
  data: Record<string, unknown>;
  messageId: string;
  taskId?: string;
  contextId?: string;
}

function parseMessage(params: Record<string, unknown>, fromText: A2aActionSet["fromText"]): ParsedMessage {
  const { message, configuration } = params;
  if (!isRecord(message)) throw invalid("params.message must be an object.", "INVALID_MESSAGE");
  if (message.role !== "ROLE_USER") throw invalid('message.role must be "ROLE_USER".', "INVALID_MESSAGE");
  if (!isId(message.messageId)) throw invalid("message.messageId must be 1 to 200 characters.", "INVALID_MESSAGE");
  for (const name of ["taskId", "contextId"] as const) {
    if (message[name] !== undefined && !isId(message[name])) {
      throw invalid(`message.${name} must be 1 to 200 characters.`, "INVALID_MESSAGE");
    }
  }
  if (configuration !== undefined && !isRecord(configuration)) {
    throw invalid("params.configuration must be an object.", "INVALID_CONFIGURATION");
  }
  if (configuration?.taskPushNotificationConfig) {
    throw new A2aRpcError(A2A_ERROR.pushNotSupported, "Push notifications are not supported.", "PUSH_NOTIFICATION_NOT_SUPPORTED");
  }
  if (!Array.isArray(message.parts) || message.parts.length !== 1) {
    throw invalid("message.parts must hold exactly one part.", "EXPECTED_ONE_PART");
  }
  const part: unknown = message.parts[0];
  if (!isRecord(part)) throw invalid("The message part must be an object.", "INVALID_MESSAGE");
  const only = (name: string) => ["text", "data", "raw", "url"].every((other) => (part[other] !== undefined) === (other === name));
  const mediaTypeOk = (accepts: (value: string) => boolean) =>
    part.mediaType === undefined || (typeof part.mediaType === "string" && accepts(part.mediaType));
  let data: Record<string, unknown>;
  if (isRecord(part.data) && only("data") && mediaTypeOk(isJsonType)) data = part.data;
  else if (fromText && typeof part.text === "string" && only("text") && mediaTypeOk((value) => /^text\/plain\b/i.test(value))) {
    data = fromText(part.text);
  } else {
    throw new A2aRpcError(
      A2A_ERROR.contentTypeNotSupported,
      `Send one ${fromText ? "text/plain part or " : ""}application/json data part, for example { "data": { "action": "..." } }.`,
      "CONTENT_TYPE_NOT_SUPPORTED",
    );
  }
  return {
    data,
    messageId: message.messageId,
    ...(message.taskId !== undefined ? { taskId: message.taskId as string } : {}),
    ...(message.contextId !== undefined ? { contextId: message.contextId as string } : {}),
  };
}

async function sendMessage(
  params: Record<string, unknown>,
  actions: A2aActionSet,
  context: A2aCallContext,
): Promise<{ task: A2aTask } | { message: A2aMessage }> {
  const { data, messageId, taskId, contextId } = parseMessage(params, actions.fromText);
  const { action: actionId, ...fields } = data;
  if (typeof actionId !== "string" || actionId === "") {
    throw invalid('The data part needs an "action". The Agent Card lists them.', "MISSING_ACTION");
  }
  const action = actions.actions.find((item) => item.id === actionId);
  if (!action) {
    throw invalid(actions.explainUnknown?.(actionId) ?? `Unknown action: "${safeLabel(actionId)}".`, "UNKNOWN_ACTION");
  }
  if (action.needsTask && taskId === undefined) {
    throw invalid(`Set message.taskId to use "${action.id}".`, "TASK_ID_REQUIRED");
  }
  if (!action.needsTask && taskId !== undefined) {
    // A2A 1.0: an unknown task is "not found"; a known one that takes no such message is "unsupported".
    await actions.getTask(taskId, context);
    throw new A2aRpcError(A2A_ERROR.unsupportedOperation, `"${action.id}" does not continue a task.`, "UNSUPPORTED_OPERATION");
  }
  const result = await action.run(fields, {
    ...context,
    messageId,
    ...(taskId !== undefined ? { taskId } : {}),
    ...(contextId !== undefined ? { contextId } : {}),
  });
  if ("task" in result) return { task: result.task };
  return {
    message: {
      messageId: crypto.randomUUID(),
      role: "ROLE_AGENT",
      parts: [
        ...(result.text !== undefined ? [{ text: result.text, mediaType: "text/plain" }] : []),
        { data: result.data, mediaType: A2A_JSON },
      ],
      ...(contextId !== undefined ? { contextId } : {}),
    },
  };
}

async function dispatch(method: string, params: unknown, actions: A2aActionSet, context: A2aCallContext): Promise<unknown> {
  if (PUSH_METHODS.has(method)) {
    throw new A2aRpcError(A2A_ERROR.pushNotSupported, "Push notifications are not supported.", "PUSH_NOTIFICATION_NOT_SUPPORTED");
  }
  if (UNAVAILABLE_METHODS.has(method)) {
    throw new A2aRpcError(A2A_ERROR.unsupportedOperation, `${method} is not supported.`, "UNSUPPORTED_OPERATION");
  }
  if (method !== "SendMessage" && method !== "GetTask" && method !== "CancelTask") {
    throw new A2aRpcError(A2A_ERROR.methodNotFound, `Method not found: ${safeLabel(method)}`);
  }
  if (!isRecord(params) || (params.tenant !== undefined && params.tenant !== "")) {
    throw invalid("params must be an object without a tenant.", "INVALID_PARAMS");
  }
  if (method === "SendMessage") return await sendMessage(params, actions, context);
  if (!isId(params.id)) throw invalid(`${method} needs a task id.`, "INVALID_TASK_ID");
  return await (method === "GetTask" ? actions.getTask(params.id, context) : actions.cancelTask(params.id, context));
}

/**
 * A2A 1.0 over JSON-RPC, without any HTTP server: request in, status and body out.
 * It checks the envelope, the version, the content type and the message shape, then runs one action.
 */
export async function handleA2aRequest(input: A2aRequestInput): Promise<A2aHttpResult> {
  const header = headerLookup(input.headers);
  let id: string | number | null = null;
  try {
    if (!isJsonType(header("content-type") ?? "")) {
      throw new A2aRpcError(
        A2A_ERROR.contentTypeNotSupported,
        "The Content-Type header must be application/json.",
        "CONTENT_TYPE_NOT_SUPPORTED",
        415,
      );
    }
    let request = input.body;
    if (typeof request === "string") {
      if (request.length > (input.maxBodyLength ?? 64_000)) {
        throw new A2aRpcError(A2A_ERROR.invalidRequest, "The request body is too large.", "BODY_TOO_LARGE", 413);
      }
      try {
        request = JSON.parse(request) as unknown;
      } catch {
        throw new A2aRpcError(A2A_ERROR.parse, "Invalid JSON payload.");
      }
    }
    if (isRecord(request) && (typeof request.id === "string" || typeof request.id === "number")) id = request.id;
    if (
      !isRecord(request) ||
      request.jsonrpc !== "2.0" ||
      typeof request.method !== "string" ||
      (request.id !== undefined && request.id !== null && id === null)
    ) {
      throw new A2aRpcError(A2A_ERROR.invalidRequest, "Invalid JSON-RPC request.");
    }
    // A notification cannot report its result, so nothing runs.
    if (request.id === undefined) return { status: 204, body: null };
    if (!/^1\.0(?:\.\d+)?$/.test(header(A2A_VERSION_HEADER)?.trim() ?? "")) {
      throw new A2aRpcError(A2A_ERROR.versionNotSupported, "Send the header A2A-Version: 1.0.", "VERSION_NOT_SUPPORTED");
    }
    const result = await dispatch(request.method, request.params, input.actions, {
      header,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    return { status: 200, body: { jsonrpc: "2.0", id, result } };
  } catch (error) {
    if (!(error instanceof A2aRpcError)) input.onError?.(error);
    const known = error instanceof A2aRpcError ? error : new A2aRpcError(A2A_ERROR.internal, "Internal error.");
    const data = known.reason
      ? [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: known.reason, domain: "xvois.com" }]
      : undefined;
    return {
      status: known.httpStatus,
      body: { jsonrpc: "2.0", id, error: { code: known.code, message: known.message, ...(data ? { data } : {}) } },
    };
  }
}
