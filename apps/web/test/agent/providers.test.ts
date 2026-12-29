import { describe, expect, it } from "vitest";
import {
  hideKeys,
  keyProblem,
  looksLikeKey,
  MODEL_ORIGINS,
  type ModelRequest,
  modelProblem,
  PROVIDER_IDS,
  PROVIDERS,
  requestModel,
} from "../../lib/agent/providers.js";
import { fakeFetch } from "./fixtures.js";

const KEY = "sk-test0000000000000000000000000000";
const DEEPSEEK = "https://api.deepseek.com/chat/completions";
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent";
const OPENAI = "https://api.openai.com/v1/responses";
const OPENROUTER = "https://openrouter.ai/api/v1/chat/completions";
const OTARI = "https://api.otari.ai/api/v1/chat/completions";
const OTARI_EU = "https://eu.api.otari.ai/api/v1/chat/completions";
const OTARI_KEY = `otk_${"0".repeat(32)}`;
const TOOL = {
  name: "list_published_offers",
  description: "Lists offers.",
  parameters: { type: "object", properties: { q: { type: "string", evil: "x" } }, additionalProperties: false },
};

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    provider: "deepseek",
    model: "deepseek-flash",
    apiKey: KEY,
    system: "Be brief.",
    messages: [{ role: "user", text: "Hello" }],
    tools: [TOOL],
    allowTools: true,
    ...overrides,
  };
}

function body(calls: Array<{ init?: RequestInit }>, index = 0): Record<string, any> {
  return JSON.parse(String(calls[index]?.init?.body)) as Record<string, any>;
}

describe("model providers", () => {
  it("sends the key only in the provider's header, never in the address or body", async () => {
    for (const [provider, model, url, header, reply] of [
      ["deepseek", "deepseek-flash", DEEPSEEK, "authorization", { choices: [{ message: { content: "Hi" } }] }],
      ["gemini", "gemini-3.8-flash", GEMINI, "x-goog-api-key", { candidates: [{ content: { parts: [{ text: "Hi" }] } }] }],
      ["openai", "gpt-6-luna", OPENAI, "authorization", { output: [{ type: "message", content: [{ type: "output_text", text: "Hi" }] }] }],
      ["openrouter", "anthropic/claude-haiku-5.5", OPENROUTER, "authorization", { choices: [{ message: { content: "Hi" } }] }],
      ["otari", "alibaba/qwen3.8-flash", OTARI, "authorization", { choices: [{ message: { content: "Hi" } }] }],
    ] as const) {
      const net = fakeFetch({ [url]: reply });
      await expect(requestModel(request({ provider, model }), net.impl)).resolves.toMatchObject({ text: "Hi", toolCalls: [] });
      expect(net.calls).toHaveLength(1);
      const init = net.calls[0]?.init;
      expect(new Headers(init?.headers).get(header)).toContain(KEY);
      expect(net.calls[0]?.url).not.toContain(KEY);
      expect(String(init?.body)).not.toContain(KEY);
      expect(init).toMatchObject({ redirect: "error", credentials: "omit", referrerPolicy: "no-referrer" });
      expect(new URL(url).origin).toBe(PROVIDERS[provider].origin);
    }
  });

  it("offers tools, passes only known schema fields and returns results to DeepSeek", async () => {
    const message = {
      content: null,
      reasoning_content: "why",
      tool_calls: [{ id: "c1", type: "function", function: { name: TOOL.name, arguments: '{"q":"a"}' } }],
    };
    const net = fakeFetch({ [DEEPSEEK]: { choices: [{ message }] } });
    const reply = await requestModel(request(), net.impl);
    expect(reply.toolCalls).toEqual([{ id: "c1", name: TOOL.name, args: { q: "a" } }]);
    expect(body(net.calls).tools[0].function.parameters).toEqual({ type: "object", properties: { q: { type: "string" } } });
    expect(body(net.calls).tool_choice).toBe("auto");

    await requestModel(
      request({
        allowTools: false,
        messages: [{ role: "user", text: "Hello" }, reply.message, { role: "tool", id: "c1", name: TOOL.name, content: "[]" }],
      }),
      net.impl,
    );
    const second = body(net.calls, 1);
    expect(second.tool_choice).toBe("none");
    expect(second.messages.slice(2)).toEqual([
      { role: "assistant", ...message },
      { role: "tool", tool_call_id: "c1", content: "[]" },
    ]);
  });

  it("returns Gemini's own parts unchanged with the tool results", async () => {
    const parts = [{ functionCall: { name: TOOL.name, args: { q: "a" } }, thoughtSignature: "sig" }];
    const net = fakeFetch({ [GEMINI]: { candidates: [{ content: { role: "model", parts } }] } });
    const gemini = { provider: "gemini", model: "gemini-3.8-flash" } as const;
    const reply = await requestModel(request(gemini), net.impl);
    expect(reply.toolCalls).toEqual([{ id: "call_0", name: TOOL.name, args: { q: "a" } }]);
    await requestModel(
      request({
        ...gemini,
        messages: [{ role: "user", text: "Hello" }, reply.message, { role: "tool", id: "call_0", name: TOOL.name, content: "[]" }],
      }),
      net.impl,
    );
    expect(body(net.calls, 1).contents).toEqual([
      { role: "user", parts: [{ text: "Hello" }] },
      { role: "model", parts },
      { role: "user", parts: [{ functionResponse: { name: TOOL.name, response: { result: "[]" } } }] },
    ]);
  });

  it("uses the Responses API for OpenAI, because its newer models call tools only there", async () => {
    const output = [
      { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "sealed" },
      { type: "function_call", id: "fc_1", call_id: "c1", name: TOOL.name, arguments: '{"q":"a"}' },
    ];
    const net = fakeFetch({ [OPENAI]: { status: "completed", error: null, output } });
    const openai = { provider: "openai", model: "gpt-6.2-sol" } as const;
    const reply = await requestModel(request(openai), net.impl);
    expect(reply.toolCalls).toEqual([{ id: "c1", name: TOOL.name, args: { q: "a" } }]);
    const first = body(net.calls);
    expect(first).toMatchObject({ model: "gpt-6.2-sol", instructions: "Be brief.", store: false, tool_choice: "auto" });
    expect(first.reasoning).toEqual({ effort: "low" });
    expect(first.tools).toEqual([
      {
        type: "function",
        name: TOOL.name,
        description: TOOL.description,
        parameters: { type: "object", properties: { q: { type: "string" } } },
        strict: false,
      },
    ]);

    await requestModel(
      request({
        ...openai,
        allowTools: false,
        messages: [
          { role: "user", text: "Earlier" },
          { role: "assistant", text: "Answer" },
          { role: "user", text: "Hello" },
          reply.message,
          { role: "tool", id: "c1", name: TOOL.name, content: "[]" },
        ],
      }),
      net.impl,
    );
    const second = body(net.calls, 1);
    expect(second.tool_choice).toBe("none");
    expect(second.input).toEqual([
      { role: "user", content: "Earlier" },
      { role: "assistant", content: "Answer" },
      { role: "user", content: "Hello" },
      ...output,
      { type: "function_call_output", call_id: "c1", output: "[]" },
    ]);
  });

  it("sends no reasoning setting to a model the visitor typed, since it may not have one", async () => {
    const net = fakeFetch({ [OPENAI]: { output: [{ type: "message", content: [{ type: "output_text", text: "Hi" }] }] } });
    await requestModel(request({ provider: "openai", model: "gpt-4.1-mini" }), net.impl);
    expect(body(net.calls)).not.toHaveProperty("reasoning");
  });

  it("sends DeepSeek's own setting to DeepSeek only", async () => {
    const reply = { choices: [{ message: { content: "Hi" } }] };
    const net = fakeFetch({ [DEEPSEEK]: reply, [OPENROUTER]: reply, [OTARI]: reply });
    await requestModel(request(), net.impl);
    await requestModel(request({ provider: "openrouter", model: "a/b" }), net.impl);
    await requestModel(request({ provider: "otari", model: "a/b", apiKey: OTARI_KEY }), net.impl);
    expect(body(net.calls, 0)).toHaveProperty("thinking");
    expect(body(net.calls, 1)).not.toHaveProperty("thinking");
    expect(body(net.calls, 2)).not.toHaveProperty("thinking");
  });

  it("returns to a router only the parts of its message that it accepts", async () => {
    const tool_calls = [{ id: "c1", type: "function", function: { name: TOOL.name, arguments: "{}" }, extra_content: { sig: "s" } }];
    const message = { role: "assistant", content: null, refusal: null, tool_calls, reasoning: "why", reasoning_details: [{ type: "x" }] };
    const net = fakeFetch({ [OPENROUTER]: { choices: [{ message }] }, [OTARI]: { choices: [{ message }] } });
    for (const provider of ["openrouter", "otari"] as const) {
      const base = { provider, model: "a/b" };
      const reply = await requestModel(request(base), net.impl);
      await requestModel(request({ ...base, messages: [{ role: "user", text: "Hello" }, reply.message] }), net.impl);
    }
    expect(body(net.calls, 1).messages[2]).toEqual({
      role: "assistant",
      content: null,
      tool_calls,
      reasoning: "why",
      reasoning_details: [{ type: "x" }],
    });
    expect(body(net.calls, 3).messages[2]).toEqual({ role: "assistant", content: null, tool_calls });
  });

  it("sends an EU key of Otari to the EU address only", async () => {
    const reply = { choices: [{ message: { content: "Hi" } }] };
    const net = fakeFetch({ [OTARI]: reply, [OTARI_EU]: reply });
    const otari = { provider: "otari", model: "alibaba/qwen3.8-flash" } as const;
    await requestModel(request({ ...otari, apiKey: `otk_v1_eu_${"0".repeat(32)}` }), net.impl);
    await requestModel(request({ ...otari, apiKey: OTARI_KEY }), net.impl);
    expect(net.calls.map((call) => call.url)).toEqual([OTARI_EU, OTARI]);
  });

  it("lists every address a key can go to, for the page's connect-src", () => {
    expect(MODEL_ORIGINS).toEqual([
      "https://api.deepseek.com",
      "https://generativelanguage.googleapis.com",
      "https://api.openai.com",
      "https://openrouter.ai",
      "https://api.otari.ai",
      "https://eu.api.otari.ai",
    ]);
  });

  it("reads an error that a router sends with status 200, and an empty OpenAI account", async () => {
    const failed = fakeFetch({ [OPENROUTER]: { error: { code: 402, message: "Insufficient credits" } } });
    await expect(requestModel(request({ provider: "openrouter", model: "a/b" }), failed.impl)).rejects.toThrow(/no credit/);
    const stopped = fakeFetch({ [OPENAI]: { status: "failed", error: { code: "server_error", message: "Odd" }, output: [] } });
    await expect(requestModel(request({ provider: "openai", model: "gpt-6-luna" }), stopped.impl)).rejects.toThrow(
      /OpenAI refused the request: Odd/,
    );
    const empty = fakeFetch({
      [OPENAI]: () => Response.json({ error: { code: "insufficient_quota", message: "Quota" } }, { status: 429 }),
    });
    await expect(requestModel(request({ provider: "openai", model: "gpt-6-luna" }), empty.impl)).rejects.toThrow(/no credit/);
  });

  it("marks unreadable tool arguments instead of guessing them", async () => {
    const message = { tool_calls: [{ id: "c1", function: { name: "x", arguments: "{oops" } }] };
    const net = fakeFetch({ [DEEPSEEK]: { choices: [{ message }] } });
    expect((await requestModel(request(), net.impl)).toolCalls).toEqual([{ id: "c1", name: "x", args: null }]);
  });

  it("gives a next step for each provider error and hides keys", async () => {
    const answer = (status: number, message: string) => () => Response.json({ error: { message } }, { status });
    const cases: Array<[() => Response | Promise<Response>, RegExp]> = [
      [answer(401, `Bad key ${KEY}`), /DeepSeek did not accept this key/],
      [answer(402, "x"), /no credit/],
      [answer(429, "x"), /too many requests/i],
      [answer(500, "x"), /not available/],
      [answer(400, `Odd ${KEY} input`), /DeepSeek refused the request: Odd \[hidden key\] input/],
      [() => Promise.reject(new TypeError("Failed to fetch")), /Could not reach DeepSeek/],
      [() => new Response("<html>"), /could not be read/],
      [() => Response.json({ choices: [] }), /empty answer/],
    ];
    for (const [route, message] of cases) {
      const error = await requestModel(request(), fakeFetch({ [DEEPSEEK]: route }).impl).catch((reason: Error) => reason);
      expect((error as Error).message).toMatch(message);
      expect((error as Error).message).not.toContain(KEY);
    }
  });

  it("recognises keys so they never go into a message", () => {
    expect(looksLikeKey(`my key is ${KEY}`)).toBe(true);
    expect(looksLikeKey(`AIza${"a".repeat(35)}`)).toBe(true);
    expect(looksLikeKey("What does the Start plan cost?")).toBe(false);
    expect(hideKeys("value odd-key-123 here", "odd-key-123")).toBe("value [hidden key] here");
  });

  it("refuses a key that belongs to another provider, so it is never sent to the wrong one", () => {
    expect(keyProblem("deepseek", KEY)).toBeNull();
    expect(keyProblem("gemini", `AIza${"a".repeat(35)}`)).toBeNull();
    expect(keyProblem("deepseek", "")).toMatch(/Enter your DeepSeek/);
    expect(keyProblem("deepseek", "two words")).toMatch(/spaces/);
    expect(keyProblem("deepseek", `AIza${"a".repeat(35)}`)).toMatch(/looks like a Gemini key/);
    expect(keyProblem("gemini", KEY)).toMatch(/another provider/);
    expect(keyProblem("deepseek", "sk-ant-api03-0000000000000000")).toMatch(/another provider/);
  });

  it("names the provider a key belongs to", () => {
    const keys = {
      gemini: ["AIza0000", "AQ.0000"],
      openai: ["sk-proj-0000", "sk-svcacct-0000"],
      openrouter: ["sk-or-v1-0000"],
      otari: [OTARI_KEY, "otk_v1_eu_0000"],
    };
    for (const [owner, samples] of Object.entries(keys)) {
      for (const key of samples) {
        for (const provider of PROVIDER_IDS) {
          const problem = keyProblem(provider, key);
          if (provider === owner) expect(problem, `${provider} ${key}`).toBeNull();
          else expect(problem, `${provider} ${key}`).toContain(`Choose ${PROVIDERS[owner as keyof typeof keys].label}, then save it.`);
        }
      }
    }
    // OpenAI's older keys look like DeepSeek's.
    expect(keyProblem("openai", KEY)).toBeNull();
    expect(keyProblem("otari", KEY)).toMatch(/Otari keys start with otk_/);
    expect(keyProblem("openrouter", KEY)).toMatch(/OpenRouter keys start with sk-or-/);
  });

  it("checks a typed model name, so a key or a sentence is never sent as one", () => {
    for (const name of ["alibaba/qwen3.8-flash", "google/gemma-4-31b-it:free", "gpt-4.1-mini"]) expect(modelProblem(name), name).toBeNull();
    for (const name of ["", "two words", "a".repeat(101), KEY]) expect(modelProblem(name), name).toMatch(/model/i);
  });
});
