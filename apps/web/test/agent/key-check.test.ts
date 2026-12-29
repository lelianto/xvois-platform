import { describe, expect, it, vi } from "vitest";
import { refusedKey } from "../../lib/agent/key-check.js";
import type { ProviderId } from "../../lib/agent/providers.js";

const KEY = "made-up-key-0123456789";
const answer = (status: number, body: unknown = {}) =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

describe("key check", () => {
  it.each([
    ["deepseek", KEY, "https://api.deepseek.com/models"],
    ["openai", KEY, "https://api.openai.com/v1/models"],
    ["openrouter", KEY, "https://openrouter.ai/api/v1/key"],
    ["otari", KEY, "https://api.otari.ai/api/v1/models"],
    ["otari", `otk_v1_eu_${KEY}`, "https://eu.api.otari.ai/api/v1/models"],
  ])("asks %s with the key in a header only", async (provider, key, address) => {
    const send = answer(200);
    await expect(refusedKey(provider as ProviderId, key, send)).resolves.toBeNull();
    const [url, options] = send.mock.calls[0] ?? [];
    expect(url).toBe(address);
    expect(options).toMatchObject({ headers: { authorization: `Bearer ${key}` }, credentials: "omit", redirect: "error" });
    expect(options?.body).toBeUndefined();
  });

  it("asks Gemini with its own header, and knows its way to refuse a key", async () => {
    const send = answer(400, { error: { message: "API key not valid. Please pass a valid API key." } });
    await expect(refusedKey("gemini", KEY, send)).resolves.toBe("Gemini did not accept this key. Check it, then try again.");
    expect(send.mock.calls[0]?.[0]).toBe("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1");
    expect(send.mock.calls[0]?.[1]?.headers).toEqual({ "x-goog-api-key": KEY });
  });

  it("says so when the provider refuses the key, without repeating it", async () => {
    const problem = await refusedKey("deepseek", KEY, answer(401, { error: { message: `Your api key ${KEY} is invalid` } }));
    expect(problem).toBe("DeepSeek did not accept this key. Check it, then try again.");
  });

  it("lets the visitor go on when the answer says nothing about the key", async () => {
    const scoped = answer(401, { error: { message: "Missing scopes: api.model.read" } });
    await expect(refusedKey("openai", KEY, scoped)).resolves.toBeNull();
    for (const status of [403, 404, 429, 503]) await expect(refusedKey("deepseek", KEY, answer(status))).resolves.toBeNull();
    const offline = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    await expect(refusedKey("deepseek", KEY, offline)).resolves.toBeNull();
  });
});
