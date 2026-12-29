import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BudgetLedger,
  createDeepSeekProvider,
  createOpenAiCompatibleProvider,
  createProviderFromEnv,
  MODEL_REGISTRY,
} from "../src/index.js";

const dirs: string[] = [];
function tempLedgerPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "xvois-provider-"));
  dirs.push(dir);
  return join(dir, "usage.json");
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

const answerSchema = z.object({ answer: z.string(), quote: z.string(), sourceUrl: z.string() });

type FetchCall = { url: string; init: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal } };
type MockFetch = (url: string, init: FetchCall["init"]) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function ledger(): BudgetLedger {
  return new BudgetLedger({ monthlyBudgetUsd: 10, hardStopUsd: 5, disabled: false, ledgerPath: tempLedgerPath() });
}

describe("OpenAI-compatible and DeepSeek providers", () => {
  it("sends a chat completions request with JSON schema guidance and maps usage into the budget ledger", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl: MockFetch = async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          model: "deepseek-flash",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answer: "Tours depart daily at 10:00.",
                  quote: "Daily tours at 10:00.",
                  sourceUrl: "https://tours.example/",
                }),
              },
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 45 },
        }),
      };
    };
    const budget = ledger();
    const provider = createDeepSeekProvider({
      apiKey: "sk-deepseek-test-key",
      model: "deepseek-flash",
      ledger: budget,
      fetchImpl: fetchImpl as never,
    });
    const controller = new AbortController();
    const result = await provider.generateStructured(
      { system: "Answer from the page.", prompt: "Question: when?", temperature: 0, maxOutputTokens: 400, signal: controller.signal },
      answerSchema,
    );
    expect(result.data).toEqual({
      answer: "Tours depart daily at 10:00.",
      quote: "Daily tours at 10:00.",
      sourceUrl: "https://tours.example/",
    });
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
    expect(result.model).toBe("deepseek-flash");
    expect(budget.spentThisMonth()).toBeGreaterThan(0);
    expect(budget.remainingUsd()).toBeLessThanOrEqual(5);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.deepseek.com/chat/completions");
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.headers).toMatchObject({
      "content-type": "application/json",
      authorization: "Bearer sk-deepseek-test-key",
    });
    expect(calls[0]?.init.signal).toBe(controller.signal);
    const body = JSON.parse(calls[0]?.init.body ?? "{}") as {
      model: string;
      messages: Array<{ role: string; content: string }>;
      response_format: { type: string };
      stream: boolean;
      max_tokens: number;
      temperature: number;
      thinking: unknown;
    };
    expect(body.model).toBe("deepseek-flash");
    expect(body.stream).toBe(false);
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.max_tokens).toBe(400);
    expect(body.temperature).toBe(0);
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.messages[0]?.role).toBe("system");
    expect(body.messages[0]?.content).toContain("Answer from the page.");
    expect(body.messages[0]?.content).toContain('"answer"');
    expect(body.messages[1]).toEqual({ role: "user", content: "Question: when?" });
  });

  it("supports an arbitrary OpenAI-compatible base URL and model", async () => {
    const calls: string[] = [];
    const bodies: string[] = [];
    const fetchImpl: MockFetch = async (url, init) => {
      calls.push(url);
      bodies.push(init.body ?? "");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({ answer: "A", quote: "Q", sourceUrl: "https://tours.example/" }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      };
    };
    const provider = createOpenAiCompatibleProvider({
      name: "local-llm",
      apiKey: "local-key",
      model: "llama3.1",
      baseUrl: "http://127.0.0.1:11434/v1/",
      ledger: ledger(),
      fetchImpl: fetchImpl as never,
    });
    expect(provider.name).toBe("local-llm");
    expect(provider.model).toBe("llama3.1");
    const result = await provider.generateStructured({ system: "S", prompt: "P" }, answerSchema);
    expect(result.data.answer).toBe("A");
    expect(calls).toEqual(["http://127.0.0.1:11434/v1/chat/completions"]);
    // "thinking" is a DeepSeek field. Other servers may reject it.
    expect(JSON.parse(bodies[0] ?? "{}")).not.toHaveProperty("thinking");
  });

  it("releases the reservation and redacts provider errors on HTTP failure", async () => {
    const budget = ledger();
    const provider = createDeepSeekProvider({
      apiKey: "sk-test",
      ledger: budget,
      fetchImpl: (async () => ({
        ok: false,
        status: 429,
        json: async () => ({ error: { message: "slow down sk-1234567890abcdefghij" } }),
      })) as never,
    });
    await expect(provider.generateStructured({ system: "S", prompt: "P" }, answerSchema)).rejects.toMatchObject({
      code: "AI_PROVIDER_ERROR",
    });
    expect(budget.spentThisMonth()).toBe(0);
    expect(budget.remainingUsd()).toBeCloseTo(5);
    try {
      await provider.generateStructured({ system: "S", prompt: "P" }, answerSchema);
    } catch (error) {
      expect((error as Error).message).not.toContain("sk-1234567890abcdefghij");
    }
  });

  it("maps invalid output to AI_PROVIDER_ERROR and cancellation to REQUEST_CANCELLED", async () => {
    const invalid = createDeepSeekProvider({
      apiKey: "sk-test",
      ledger: ledger(),
      fetchImpl: (async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: "not json" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
      })) as never,
    });
    await expect(invalid.generateStructured({ system: "S", prompt: "P" }, answerSchema)).rejects.toMatchObject({
      code: "AI_PROVIDER_ERROR",
    });

    const controller = new AbortController();
    const budget = ledger();
    const aborted = createDeepSeekProvider({
      apiKey: "sk-test",
      ledger: budget,
      fetchImpl: (async (_url: string, init: { signal?: AbortSignal }) => {
        return await new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        });
      }) as never,
    });
    const promise = aborted.generateStructured({ system: "S", prompt: "P", signal: controller.signal }, answerSchema);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: "REQUEST_CANCELLED" });
    expect(budget.spentThisMonth()).toBe(0);
    expect(budget.remainingUsd()).toBeCloseTo(5);
  });
});

describe("provider selection from the environment", () => {
  it("selects DeepSeek by default when only a DeepSeek key is present", () => {
    const provider = createProviderFromEnv({ env: { DEEPSEEK_API_KEY: "sk-deepseek" } });
    expect(provider?.name).toBe("deepseek");
    expect(provider?.model).toBe("deepseek-flash");

    const pro = createProviderFromEnv({ env: { DEEPSEEK_API_KEY: "sk-deepseek", DEEPSEEK_MODEL: "deepseek-v4-pro" } });
    expect(pro?.model).toBe("deepseek-v4-pro");

    const overridden = createProviderFromEnv({
      env: { DEEPSEEK_API_KEY: "sk-deepseek", DEEPSEEK_MODEL: "deepseek-v4-pro" },
      model: "deepseek-flash",
    });
    expect(overridden?.model).toBe("deepseek-flash");
  });

  it("keeps Gemini working and supports an explicit OpenAI-compatible provider", () => {
    const gemini = createProviderFromEnv({ env: { GOOGLE_AI_STUDIO_API_KEY: "AIza-test", GEMINI_MODEL: "gemini-3.5-flash-lite" } });
    expect(gemini?.name).toBe("gemini");
    expect(gemini?.model).toBe("gemini-3.5-flash-lite");
    expect(createProviderFromEnv({ env: { GOOGLE_AI_STUDIO_API_KEY: "AIza-test" } })?.model).toBe("gemini-3.8-flash");

    const explicitGemini = createProviderFromEnv({
      env: { XVOIS_LLM_PROVIDER: "gemini", DEEPSEEK_API_KEY: "sk-deepseek", GOOGLE_AI_STUDIO_API_KEY: "AIza-test" },
    });
    expect(explicitGemini?.name).toBe("gemini");

    const compatible = createProviderFromEnv({
      env: {
        XVOIS_LLM_PROVIDER: "openai-compatible",
        OPENAI_API_KEY: "sk-openai-test",
        XVOIS_LLM_BASE_URL: "https://api.openai.com/v1",
        XVOIS_LLM_MODEL: "gpt-4o-mini",
      },
    });
    expect(compatible?.name).toBe("openai-compatible");
    expect(compatible?.model).toBe("gpt-4o-mini");

    const withGenericKey = createProviderFromEnv({
      env: {
        XVOIS_LLM_PROVIDER: "openai-compatible",
        XVOIS_LLM_API_KEY: "generic-key",
        XVOIS_LLM_BASE_URL: "http://127.0.0.1:11434/v1",
        XVOIS_LLM_MODEL: "llama3.1",
      },
    });
    expect(withGenericKey?.name).toBe("openai-compatible");
    expect(withGenericKey?.model).toBe("llama3.1");
  });

  it("returns undefined when the selected provider has no key", () => {
    expect(createProviderFromEnv({ env: {} })).toBeUndefined();
    expect(createProviderFromEnv({ env: { XVOIS_LLM_PROVIDER: "deepseek", GOOGLE_AI_STUDIO_API_KEY: "AIza-test" } })).toBeUndefined();
    expect(createProviderFromEnv({ env: { XVOIS_LLM_PROVIDER: "unknown", DEEPSEEK_API_KEY: "sk-deepseek" } })).toBeUndefined();
  });

  it("prices only current models, at the highest published rate", () => {
    const prices = Object.values(MODEL_REGISTRY).map((info) => [info.id, info.inputUsdPerMillion, info.outputUsdPerMillion]);
    expect(prices).toEqual([
      ["gemini-3.5-flash-lite", 0.3, 2.5],
      ["gemini-3.8-flash", 1.5, 7.5],
      ["deepseek-flash", 0.3, 1.2],
      ["deepseek-v4-pro", 1.32, 3.96],
    ]);
  });
});
