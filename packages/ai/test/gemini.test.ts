import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { BudgetLedger, createGeminiProvider, estimateCostUsd } from "../src/index.js";

const generateContent = vi.hoisted(() => vi.fn());
vi.mock("@google/genai", () => ({
  GoogleGenAI: class {
    models = { generateContent };
  },
}));

const schema = z.object({ answer: z.string() });
let dir = "";
let ledger: BudgetLedger;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xvois-gemini-"));
  ledger = new BudgetLedger({ monthlyBudgetUsd: 10, hardStopUsd: 5, disabled: false, ledgerPath: join(dir, "usage.json") });
  generateContent.mockReset();
  generateContent.mockResolvedValue({
    text: '{"answer":"A"}',
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 300 },
  });
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function sentRequest(): { model: string; config: Record<string, unknown> } {
  return generateContent.mock.calls[0]?.[0] as { model: string; config: Record<string, unknown> };
}

describe("Gemini provider", () => {
  it("limits thinking, leaves room for it, and drops the deprecated temperature", async () => {
    const provider = createGeminiProvider({ apiKey: "test-key", ledger });
    await provider.generateStructured({ system: "S", prompt: "P", temperature: 0, maxOutputTokens: 800 }, schema);
    const { model, config } = sentRequest();
    expect(model).toBe("gemini-3.8-flash");
    expect(config.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
    expect(config.maxOutputTokens).toBe(2000);
    expect(config).not.toHaveProperty("temperature");
  });

  it("counts thinking tokens as billed output", async () => {
    const provider = createGeminiProvider({ apiKey: "test-key", ledger });
    const result = await provider.generateStructured({ system: "S", prompt: "P" }, schema);
    expect(result.usage).toEqual({ inputTokens: 100, outputTokens: 320 });
    expect(ledger.spentThisMonth()).toBeCloseTo(estimateCostUsd("gemini-3.8-flash", { inputTokens: 100, outputTokens: 320 }), 8);
  });

  it("sends no thinking level to a model it does not know", async () => {
    const provider = createGeminiProvider({ apiKey: "test-key", model: "gemini-custom", ledger });
    await provider.generateStructured({ system: "S", prompt: "P" }, schema);
    expect(sentRequest().config).not.toHaveProperty("thinkingConfig");
  });
});
