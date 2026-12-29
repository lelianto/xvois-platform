import { AgentError, isRecord } from "./network";

interface Provider {
  label: string;
  origin: string;
  /** The first one is the default. All of them can call tools. */
  models: readonly [string, ...string[]];
  /** The visitor can also type the name of a model that is not listed. */
  anyModel: boolean;
  /** How this provider's keys start, when only its keys start so. */
  keyPrefixes: readonly string[];
  /** Every key of this provider starts with one of keyPrefixes. */
  strictPrefix: boolean;
  keyPlaceholder: string;
  keyPage: string;
}

/** Model providers a visitor can use with their own key. */
export const PROVIDERS = {
  deepseek: {
    label: "DeepSeek",
    origin: "https://api.deepseek.com",
    anyModel: false,
    keyPrefixes: [],
    strictPrefix: false,
    models: ["deepseek-flash", "deepseek-v4-pro"],
    keyPlaceholder: "sk-...",
    keyPage: "https://platform.deepseek.com/api_keys",
  },
  gemini: {
    label: "Gemini",
    origin: "https://generativelanguage.googleapis.com",
    anyModel: false,
    keyPrefixes: ["AIza", "AQ."],
    strictPrefix: false,
    models: ["gemini-3.8-flash", "gemini-3.5-flash-lite"],
    keyPlaceholder: "AIza...",
    keyPage: "https://aistudio.google.com/apikey",
  },
  openai: {
    label: "OpenAI",
    origin: "https://api.openai.com",
    models: ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol"],
    anyModel: true,
    keyPrefixes: ["sk-proj-", "sk-svcacct-"],
    strictPrefix: false,
    keyPlaceholder: "sk-proj-...",
    keyPage: "https://platform.openai.com/api-keys",
  },
  openrouter: {
    label: "OpenRouter",
    origin: "https://openrouter.ai",
    models: ["anthropic/claude-haiku-5.5", "qwen/qwen3.8-flash", "google/gemma-4-31b-it:free"],
    anyModel: true,
    keyPrefixes: ["sk-or-"],
    strictPrefix: true,
    keyPlaceholder: "sk-or-...",
    keyPage: "https://openrouter.ai/settings/keys",
  },
  otari: {
    label: "Otari",
    origin: "https://api.otari.ai",
    models: ["alibaba/qwen3.8-flash"],
    anyModel: true,
    keyPrefixes: ["otk_"],
    strictPrefix: true,
    keyPlaceholder: "otk_...",
    keyPage: "https://otari.ai/dashboard#/keys",
  },
} as const satisfies Record<string, Provider>;

export type ProviderId = keyof typeof PROVIDERS;
export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

/** Otari keeps EU accounts apart: a key from there works only at this address, and other keys never do. */
const OTARI_EU = { keyPrefix: "otk_v1_eu_", origin: "https://eu.api.otari.ai" };

/** Every address a model key can go to. This is also the page's connect-src. */
export const MODEL_ORIGINS: readonly string[] = [...PROVIDER_IDS.map((id) => PROVIDERS[id].origin), OTARI_EU.origin];

export interface ToolDefinition {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  /** Null when the model sent arguments that are not a JSON object. */
  args: Record<string, unknown> | null;
}

export type ChatMessage =
  | { role: "user"; text: string }
  /** raw is the provider's own message. It goes back unchanged, since providers sign or check it. */
  | { role: "assistant"; text: string; raw?: unknown }
  | { role: "tool"; id: string; name: string; content: string };

export interface ModelRequest {
  provider: ProviderId;
  model: string;
  apiKey: string;
  system: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  allowTools: boolean;
  signal?: AbortSignal;
}

export interface ModelReply {
  text: string;
  toolCalls: ToolCall[];
  message: ChatMessage;
}

const TIMEOUT_MS = 90_000;
const MAX_OUTPUT_TOKENS = 2000;
/** Where a model may think before it answers. The thinking counts too, and would use up the smaller limit. */
const MAX_THINKING_OUTPUT_TOKENS = 4000;
const HIDDEN = "[hidden key]";
const KEY_SHAPES = [/\bAIza[0-9A-Za-z_-]{20,}/, /\bAQ\.[0-9A-Za-z_-]{20,}/, /\b(?:sk|otk|gsk|hf|xai)[-_][0-9A-Za-z_-]{16,}/];

export function looksLikeKey(text: string): boolean {
  return KEY_SHAPES.some((shape) => shape.test(text));
}

/** Keys of providers that are not offered here. */
const OTHER_PROVIDERS = /^(sk-ant-|gsk_|hf_|xai-)/;

/** Says why a key cannot be used, or null. Stops a key from going to a provider it does not belong to. */
export function keyProblem(provider: ProviderId, key: string): string | null {
  const { label, keyPrefixes, strictPrefix }: Provider = PROVIDERS[provider];
  if (!key) return `Enter your ${label} API key.`;
  if (/[^\x21-\x7e]/.test(key)) return "The key has spaces or unusual characters. Copy it again.";
  const owner = PROVIDER_IDS.find((id) => PROVIDERS[id].keyPrefixes.some((prefix) => key.startsWith(prefix)));
  if (owner && owner !== provider) {
    const name = PROVIDERS[owner].label;
    return `This looks like ${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} key. Choose ${name}, then save it.`;
  }
  if (OTHER_PROVIDERS.test(key) || (provider === "gemini" && key.startsWith("sk-"))) {
    return `This looks like a key for another provider, not ${label}. It was not saved.`;
  }
  if (strictPrefix && !owner) return `${label} keys start with ${keyPrefixes.join(" or ")}. Check the key, then save it again.`;
  return null;
}

/** Says why a typed model name cannot be used, or null. */
export function modelProblem(model: string): string | null {
  if (!model) return "Enter the name of a model.";
  if (!/^[\w.:/@-]{1,100}$/.test(model) || looksLikeKey(model))
    return "This is not a model name. Copy it from your provider's list of models.";
  return null;
}

export function hideKeys(text: string, apiKey?: string): string {
  let output = apiKey ? text.split(apiKey).join(HIDDEN) : text;
  for (const shape of KEY_SHAPES) output = output.replace(new RegExp(shape.source, "g"), HIDDEN);
  return output;
}

/** Copies only the schema fields every provider accepts. A partner writes some of these schemas. */
function cleanSchema(schema: unknown, depth = 0): Record<string, unknown> {
  if (!isRecord(schema) || depth > 4) return { type: "string" };
  const clean: Record<string, unknown> = { type: typeof schema.type === "string" ? schema.type : "string" };
  if (typeof schema.description === "string") clean.description = schema.description.slice(0, 300);
  if (Array.isArray(schema.enum)) clean.enum = schema.enum.filter((item) => typeof item === "string").slice(0, 50);
  if (Array.isArray(schema.required)) clean.required = schema.required.filter((item) => typeof item === "string");
  if (isRecord(schema.items)) clean.items = cleanSchema(schema.items, depth + 1);
  if (isRecord(schema.properties)) {
    clean.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, item]) => [key, cleanSchema(item, depth + 1)]));
  }
  return clean;
}

const EMPTY_SCHEMA = { type: "object", properties: {} };

function parseArgs(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (value === undefined || value === "") return {};
  try {
    const parsed = JSON.parse(String(value)) as unknown;
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

interface Wire {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  read: (payload: unknown) => ModelReply;
}

type ChatProviderId = Exclude<ProviderId, "gemini" | "openai">;

/** What differs between the providers that share the Chat Completions format. */
const CHAT: Record<ChatProviderId, { path: string; body: Record<string, unknown>; returned?: readonly string[] }> = {
  deepseek: {
    path: "/chat/completions",
    // DeepSeek thinks at high effort by default, which is slow for a short chat answer.
    body: { max_tokens: MAX_OUTPUT_TOKENS, thinking: { type: "disabled" } },
  },
  // Routers add fields of their own to a reply, and the model behind them can refuse those in the next request.
  openrouter: {
    path: "/api/v1/chat/completions",
    body: { max_tokens: MAX_THINKING_OUTPUT_TOKENS },
    returned: ["content", "tool_calls", "reasoning", "reasoning_details"],
  },
  otari: { path: "/api/v1/chat/completions", body: { max_tokens: MAX_THINKING_OUTPUT_TOKENS }, returned: ["content", "tool_calls"] },
};

function chatWire(request: ModelRequest, provider: ChatProviderId): Wire {
  const { path, body, returned } = CHAT[provider];
  const origin = provider === "otari" && request.apiKey.startsWith(OTARI_EU.keyPrefix) ? OTARI_EU.origin : PROVIDERS[provider].origin;
  const messages = request.messages.map((message) => {
    if (message.role === "user") return { role: "user", content: message.text };
    if (message.role === "tool") return { role: "tool", tool_call_id: message.id, content: message.content };
    if (!isRecord(message.raw)) return { role: "assistant", content: message.text };
    const parts = Object.entries(message.raw).filter(([name]) => !returned || returned.includes(name));
    return { role: "assistant", ...Object.fromEntries(parts) };
  });
  return {
    url: `${origin}${path}`,
    headers: { authorization: `Bearer ${request.apiKey}` },
    body: {
      model: request.model,
      messages: [{ role: "system", content: request.system }, ...messages],
      stream: false,
      ...body,
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              function: { name: tool.name, description: tool.description, parameters: cleanSchema(tool.parameters ?? EMPTY_SCHEMA) },
            })),
            tool_choice: request.allowTools ? "auto" : "none",
          }
        : {}),
    },
    read(payload) {
      const choice = isRecord(payload) && Array.isArray(payload.choices) ? payload.choices[0] : undefined;
      const raw = isRecord(choice) && isRecord(choice.message) ? choice.message : {};
      const text = typeof raw.content === "string" ? raw.content : "";
      const toolCalls = (Array.isArray(raw.tool_calls) ? raw.tool_calls : []).filter(isRecord).map((call, index) => {
        const fn = isRecord(call.function) ? call.function : {};
        return { id: String(call.id ?? `call_${index}`), name: String(fn.name ?? ""), args: parseArgs(fn.arguments) };
      });
      return { text, toolCalls, message: { role: "assistant", text, raw } };
    },
  };
}

/** OpenAI's Responses API. Its newer models refuse tools in the older Chat Completions format. */
function openAiWire(request: ModelRequest): Wire {
  const listed: readonly string[] = PROVIDERS.openai.models;
  const input = request.messages.flatMap((message): unknown[] => {
    if (message.role === "user") return [{ role: "user", content: message.text }];
    if (message.role === "tool") return [{ type: "function_call_output", call_id: message.id, output: message.content }];
    return Array.isArray(message.raw) ? message.raw : [{ role: "assistant", content: message.text }];
  });
  return {
    url: `${PROVIDERS.openai.origin}/v1/responses`,
    headers: { authorization: `Bearer ${request.apiKey}` },
    body: {
      model: request.model,
      instructions: request.system,
      input,
      max_output_tokens: MAX_THINKING_OUTPUT_TOKENS,
      // OpenAI keeps no copy to continue from. The page sends the whole conversation each time.
      store: false,
      // A typed model may not think, and then refuses this setting.
      ...(listed.includes(request.model) ? { reasoning: { effort: "low" } } : {}),
      ...(request.tools.length > 0
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              name: tool.name,
              description: tool.description,
              parameters: cleanSchema(tool.parameters ?? EMPTY_SCHEMA),
              strict: false,
            })),
            tool_choice: request.allowTools ? "auto" : "none",
          }
        : {}),
    },
    read(payload) {
      const raw = (isRecord(payload) && Array.isArray(payload.output) ? payload.output : []).filter(isRecord);
      const text = raw
        .flatMap((item) => (item.type === "message" && Array.isArray(item.content) ? item.content : []))
        .map((part) => (isRecord(part) && part.type === "output_text" && typeof part.text === "string" ? part.text : ""))
        .join("");
      const toolCalls = raw
        .filter((item) => item.type === "function_call")
        .map((call, index) => ({
          id: String(call.call_id ?? `call_${index}`),
          name: String(call.name ?? ""),
          args: parseArgs(call.arguments),
        }));
      return { text, toolCalls, message: { role: "assistant", text, raw } };
    },
  };
}

function geminiWire(request: ModelRequest): Wire {
  const contents: Array<{ role: string; parts: unknown[] }> = [];
  for (const message of request.messages) {
    if (message.role === "tool") {
      const part = { functionResponse: { name: message.name, response: { result: message.content } } };
      const last = contents.at(-1);
      // Results of one step go back together, in the order of the calls.
      if (last?.role === "user" && isRecord(last.parts[0]) && "functionResponse" in last.parts[0]) last.parts.push(part);
      else contents.push({ role: "user", parts: [part] });
    } else if (message.role === "user") {
      contents.push({ role: "user", parts: [{ text: message.text }] });
    } else {
      contents.push({ role: "model", parts: Array.isArray(message.raw) ? message.raw : [{ text: message.text }] });
    }
  }
  return {
    url: `${PROVIDERS.gemini.origin}/v1beta/models/${encodeURIComponent(request.model)}:generateContent`,
    headers: { "x-goog-api-key": request.apiKey },
    body: {
      systemInstruction: { parts: [{ text: request.system }] },
      contents,
      generationConfig: { maxOutputTokens: MAX_OUTPUT_TOKENS },
      ...(request.tools.length > 0
        ? {
            tools: [
              {
                functionDeclarations: request.tools.map((tool) => ({
                  name: tool.name,
                  description: tool.description,
                  ...(tool.parameters ? { parameters: cleanSchema(tool.parameters) } : {}),
                })),
              },
            ],
            toolConfig: { functionCallingConfig: { mode: request.allowTools ? "AUTO" : "NONE" } },
          }
        : {}),
    },
    read(payload) {
      const candidate = isRecord(payload) && Array.isArray(payload.candidates) ? payload.candidates[0] : undefined;
      const content = isRecord(candidate) && isRecord(candidate.content) ? candidate.content : {};
      const raw = (Array.isArray(content.parts) ? content.parts : []).filter(isRecord);
      const text = raw.map((part) => (typeof part.text === "string" && part.thought !== true ? part.text : "")).join("");
      const toolCalls = raw
        .map((part) => part.functionCall)
        .filter(isRecord)
        .map((call, index) => ({ id: `call_${index}`, name: String(call.name ?? ""), args: parseArgs(call.args) }));
      return { text, toolCalls, message: { role: "assistant", text, raw } };
    },
  };
}

function statusError(status: number, label: string, detail: string): AgentError {
  if (status === 401 || status === 403)
    return new AgentError("KEY_REFUSED", `${label} did not accept this key. Check it, then save it again.`);
  if (status === 402) return new AgentError("NO_CREDIT", `Your ${label} account has no credit left. Top it up, then try again.`);
  if (status === 429) return new AgentError("RATE_LIMITED", `${label} says too many requests were sent. Wait a moment, then try again.`);
  if (status >= 500) return new AgentError("PROVIDER_DOWN", `${label} is not available right now. Try again in a moment.`);
  return new AgentError("PROVIDER_REFUSED", `${label} refused the request${detail ? `: ${detail}` : ` with error ${status}.`}`);
}

function wireOf(request: ModelRequest): Wire {
  if (request.provider === "gemini") return geminiWire(request);
  if (request.provider === "openai") return openAiWire(request);
  return chatWire(request, request.provider);
}

/** Sends one request straight from the browser to the chosen provider. This is the only place that uses the key. */
export async function requestModel(request: ModelRequest, fetchImpl: typeof fetch = fetch): Promise<ModelReply> {
  const { label } = PROVIDERS[request.provider];
  const wire = wireOf(request);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(wire.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...wire.headers },
      body: JSON.stringify(wire.body),
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: request.signal ? AbortSignal.any([request.signal, timeout]) : timeout,
    });
  } catch {
    if (request.signal?.aborted) throw new AgentError("STOPPED", "Stopped.");
    throw new AgentError("PROVIDER_UNREACHABLE", `Could not reach ${label}. Check your connection, then try again.`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (request.signal?.aborted) throw new AgentError("STOPPED", "Stopped.");
    if (!response.ok) throw statusError(response.status, label, "");
    throw new AgentError("PROVIDER_INVALID", `The answer from ${label} could not be read. Try again.`);
  }
  // A router can answer 200 and still report an error of the model behind it.
  const failure = isRecord(payload) && isRecord(payload.error) ? payload.error : undefined;
  if (!response.ok || failure) {
    const detail = String(failure?.message ?? "");
    let status = response.ok ? (typeof failure?.code === "number" ? failure.code : 400) : response.status;
    // Gemini reports a wrong key as 400, and OpenAI an account without credit as 429.
    if (status === 400 && /api key not valid/i.test(detail)) status = 401;
    if (failure?.code === "insufficient_quota") status = 402;
    throw statusError(status, label, hideKeys(detail, request.apiKey).slice(0, 200));
  }
  const reply = wire.read(payload);
  if (!reply.text.trim() && reply.toolCalls.length === 0) {
    throw new AgentError("PROVIDER_EMPTY", `${label} sent an empty answer. Try again.`);
  }
  return reply;
}
