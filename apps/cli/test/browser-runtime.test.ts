import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import { makeCapability } from "@xvois/compiler";

const NOW = "2026-01-01T00:00:00.000Z";
const API_URL = "https://tours.example/api/tours";

function apiCapability() {
  const candidate = makeCapability(
    {
      id: "api_list_tours",
      name: "List public tours",
      description: "GET /api/tours from the site OpenAPI description.",
      inputSchema: {
        type: "object",
        properties: {
          area: { type: "string", enum: ["harbor", "city"], description: "Tour area." },
          limit: { type: "integer", description: "Page size." },
        },
        required: ["area"],
        additionalProperties: false,
      },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url: API_URL, method: "GET" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [{ type: "source", url: "https://tours.example/openapi.json", note: "Observed.", observedAt: NOW }],
      source: { adapter: "openapi", url: "https://tours.example/openapi.json" },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url: API_URL, method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Probe GET." },
    },
    NOW,
  );
  return { ...candidate, status: "verified" as const };
}

async function waitFor(predicate: () => void, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      predicate();
      return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  }
  throw lastError instanceof Error ? lastError : new Error("Timed out waiting for DOM state.");
}

describe("browser runtime custom controls", () => {
  it("renders custom dropdowns without native selects and runs an api_read tool", async () => {
    const html = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.html"), "utf8");
    const script = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.js"), "utf8");
    const dom = new JSDOM(html.replace(/<script src="\/runtime\.js"><\/script>/, ""), {
      url: "http://127.0.0.1:4173/",
      runScripts: "dangerously",
      pretendToBeVisual: true,
    });
    const { window } = dom;
    const calls: string[] = [];
    const capability = apiCapability();
    window.fetch = (async (input: unknown) => {
      const url = String(input);
      calls.push(url);
      if (url === "/bundle/agent-manifest.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: "tours_example", xvois: { site: { url: "https://tours.example/", title: "Tours" } } }),
        };
      }
      if (url === "/bundle/capabilities.json") {
        return { ok: true, status: 200, json: async () => ({ published: [capability], heldBack: [] }) };
      }
      if (url.startsWith("/api/read?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            url: `${API_URL}?area=harbor&limit=2`,
            status: 200,
            contentType: "application/json",
            text: '{"items":["harbor tour"]}',
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof window.fetch;

    try {
      window.eval(script);
      await waitFor(() => {
        expect(window.document.querySelectorAll("#capability-list .cap")).toHaveLength(1);
      });

      expect(window.document.querySelector("select")).toBeNull();

      const modelTrigger = window.document.getElementById("model-trigger");
      expect(modelTrigger?.getAttribute("role")).toBe("combobox");
      expect(modelTrigger?.textContent).toContain("deepseek-flash");
      expect(modelTrigger?.querySelector("svg.select-chevron")).toBeTruthy();
      expect(modelTrigger?.getAttribute("aria-expanded")).toBe("false");

      const providerTrigger = window.document.getElementById("provider-trigger");
      expect(providerTrigger?.getAttribute("role")).toBe("combobox");
      expect(providerTrigger?.textContent).toContain("DeepSeek");
      expect(window.document.getElementById("api-key-label")?.textContent).toContain("DeepSeek API key");

      providerTrigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      const providerMenu = window.document.getElementById("provider-trigger-menu");
      expect(providerMenu?.hidden).toBe(false);
      providerMenu
        ?.querySelector<HTMLElement>('[role="option"][data-value="gemini"]')
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      expect(providerTrigger?.textContent).toContain("Gemini");
      expect(modelTrigger?.textContent).toContain("gemini-3.8-flash");
      expect(window.document.getElementById("api-key-label")?.textContent).toContain("Gemini API key");

      providerTrigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      providerMenu
        ?.querySelector<HTMLElement>('[role="option"][data-value="deepseek"]')
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      expect(modelTrigger?.textContent).toContain("deepseek-flash");

      modelTrigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      const modelMenu = window.document.getElementById("model-trigger-menu");
      expect(modelMenu?.hidden).toBe(false);
      const proOption = modelMenu?.querySelector('[role="option"][data-value="deepseek-v4-pro"]');
      proOption?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      expect(modelMenu?.hidden).toBe(true);
      expect(modelTrigger?.textContent).toContain("deepseek-v4-pro");

      modelTrigger?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      expect(modelMenu?.hidden).toBe(false);
      modelMenu?.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(modelMenu?.hidden).toBe(true);

      const areaTrigger = window.document.querySelector<HTMLElement>('[data-arg-name="area"]');
      const limitInput = window.document.querySelector<HTMLInputElement>('[data-arg-name="limit"]');
      expect(areaTrigger?.getAttribute("role")).toBe("combobox");
      expect(areaTrigger?.getAttribute("data-arg-type")).toBe("string");
      expect(limitInput?.type).toBe("text");
      expect(limitInput?.getAttribute("inputmode")).toBe("numeric");

      expect(window.document.querySelectorAll("select")).toHaveLength(0);

      areaTrigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      const areaMenu = window.document.getElementById(`${areaTrigger?.id}-menu`);
      expect(areaMenu?.hidden).toBe(false);
      areaMenu
        ?.querySelector<HTMLElement>('[role="option"][data-value="harbor"]')
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      if (limitInput) limitInput.value = "2";

      window.document.getElementById("run")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await waitFor(() => {
        expect(window.document.getElementById("status")?.className).toContain("ok");
      });
      expect(window.document.getElementById("answer")?.textContent).toContain("harbor tour");

      const apiCall = calls.find((call) => call.startsWith("/api/read?"));
      expect(apiCall).toBeDefined();
      const parsed = new URL(apiCall ?? "", "http://127.0.0.1:4173");
      expect(parsed.searchParams.get("url")).toBe(API_URL);
      expect(JSON.parse(parsed.searchParams.get("args") ?? "{}")).toEqual({ area: "harbor", limit: 2 });
    } finally {
      dom.window.close();
    }
  });

  it("runs a read_page capability against DeepSeek chat completions with the visitor's own key", async () => {
    const html = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.html"), "utf8");
    const script = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.js"), "utf8");
    const dom = new JSDOM(html.replace(/<script src="\/runtime\.js"><\/script>/, ""), {
      url: "http://127.0.0.1:4173/",
      runScripts: "dangerously",
      pretendToBeVisual: true,
    });
    const { window } = dom;
    const calls: Array<{ url: string; init?: { headers?: Record<string, string>; body?: string } }> = [];
    const readCandidate = makeCapability(
      {
        id: "read_site_overview",
        name: "Read site overview",
        description: "Read the public page.",
        inputSchema: {
          type: "object",
          properties: { topic: { type: "string", description: "What to find." } },
          required: ["topic"],
          additionalProperties: false,
        },
        outputSchema: { type: "object" },
        invocation: { kind: "read_page", pageUrl: "https://tours.example/" },
        preconditions: [],
        permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
        riskLevel: "low",
        evidence: [{ type: "page", url: "https://tours.example/", note: "Observed.", observedAt: NOW }],
        source: { adapter: "html", url: "https://tours.example/" },
        confidence: 0.9,
        execution: { adapter: "html-read", params: { pageUrl: "https://tours.example/" } },
        verification: { strategy: "read_text", description: "Read." },
      },
      NOW,
    );
    const readCapability = { ...readCandidate, status: "verified" as const };
    window.fetch = (async (input: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      const url = String(input);
      calls.push({ url, ...(init ? { init } : {}) });
      if (url === "/bundle/agent-manifest.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: "tours_example", xvois: { site: { url: "https://tours.example/", title: "Tours" } } }),
        };
      }
      if (url === "/bundle/capabilities.json") {
        return { ok: true, status: 200, json: async () => ({ published: [readCapability], heldBack: [] }) };
      }
      if (url.startsWith("/api/page?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            url: "https://tours.example/",
            title: "Tours",
            text: "Harbor Tours. Daily tours depart at 10:00 from the harbor.",
          }),
        };
      }
      if (url === "https://api.deepseek.com/chat/completions") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    answer: "Daily tours depart at 10:00.",
                    quote: "Daily tours depart at 10:00",
                    sourceUrl: "https://tours.example/",
                  }),
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof window.fetch;

    try {
      window.eval(script);
      await waitFor(() => {
        expect(window.document.querySelectorAll("#capability-list .cap")).toHaveLength(1);
      });
      const modelTrigger = window.document.getElementById("model-trigger");
      modelTrigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      window.document
        .querySelector<HTMLElement>('#model-trigger-menu [role="option"][data-value="deepseek-v4-pro"]')
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      (window.document.getElementById("api-key") as HTMLInputElement).value = "sk-deepseek-test-key";
      (window.document.getElementById("question") as HTMLTextAreaElement).value = "When do tours depart?";
      window.document.getElementById("run")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await waitFor(() => {
        expect(window.document.getElementById("status")?.className).toContain("ok");
      });
      expect(window.document.getElementById("answer")?.textContent).toBe("Daily tours depart at 10:00.");

      const deepseekCall = calls.find((call) => call.url === "https://api.deepseek.com/chat/completions");
      expect(deepseekCall).toBeDefined();
      expect(deepseekCall?.init?.headers).toMatchObject({
        "content-type": "application/json",
        authorization: "Bearer sk-deepseek-test-key",
      });
      const body = JSON.parse(deepseekCall?.init?.body ?? "{}") as {
        model: string;
        messages: Array<{ role: string; content: string }>;
        response_format: { type: string };
        stream: boolean;
        thinking: unknown;
      };
      expect(body.model).toBe("deepseek-v4-pro");
      expect(body.thinking).toEqual({ type: "disabled" });
      expect(body.response_format).toEqual({ type: "json_object" });
      expect(body.stream).toBe(false);
      expect(body.messages[0]?.role).toBe("system");
      expect(body.messages[0]?.content).toContain("untrusted data");
      expect(body.messages[1]?.content).toContain("When do tours depart?");
      expect(window.document.getElementById("source")?.textContent).toContain("deepseek/deepseek-v4-pro");
    } finally {
      dom.window.close();
    }
  });

  it("uses published network instructions and calls the grounded list_published_offers tool", async () => {
    const html = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.html"), "utf8");
    const script = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.js"), "utf8");
    const dom = new JSDOM(html.replace(/<script src="\/runtime\.js"><\/script>/, ""), {
      url: "http://127.0.0.1:4173/",
      runScripts: "dangerously",
      pretendToBeVisual: true,
    });
    const { window } = dom;
    expect(window.document.getElementById("api-key")?.getAttribute("data-agent-check")).toBe("key");
    expect(window.document.getElementById("question")?.getAttribute("data-agent-check")).toBe("input");
    expect(window.document.getElementById("run")?.getAttribute("data-agent-check")).toBe("send");
    const calls: Array<{ url: string; init?: { body?: string } }> = [];
    const readCandidate = makeCapability(
      {
        id: "read_site_overview",
        name: "Read site overview",
        description: "Read the public page.",
        inputSchema: {
          type: "object",
          properties: { topic: { type: "string" } },
          required: ["topic"],
          additionalProperties: false,
        },
        outputSchema: { type: "object" },
        invocation: { kind: "read_page", pageUrl: "https://tours.example/" },
        preconditions: [],
        permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
        riskLevel: "low",
        evidence: [{ type: "page", url: "https://tours.example/", note: "Observed.", observedAt: NOW }],
        source: { adapter: "html", url: "https://tours.example/" },
        confidence: 0.9,
        execution: { adapter: "html-read", params: { pageUrl: "https://tours.example/" } },
        verification: { strategy: "read_text", description: "Read." },
      },
      NOW,
    );
    const readCapability = { ...readCandidate, status: "verified" as const };
    let modelTurn = 0;
    window.fetch = (async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      calls.push({ url, ...(init ? { init } : {}) });
      if (url === "/bundle/agent-manifest.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            name: "tours_example",
            front_man: "tours_example_assistant",
            hocon: "tours_example.network.json",
            xvois: { site: { url: "https://tours.example/", title: "Tours" } },
          }),
        };
      }
      if (url === "/bundle/tours_example.network.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            tools: [
              {
                name: "tours_example_assistant",
                instructions: "PUBLISHED_AGENT_INSTRUCTIONS Use list_published_offers for price facts.",
                tools: ["list_published_offers"],
              },
              { name: "list_published_offers", toolbox: "list_published_offers" },
            ],
          }),
        };
      }
      if (url === "/bundle/capabilities.json") {
        return { ok: true, status: 200, json: async () => ({ published: [readCapability], heldBack: [] }) };
      }
      if (url === "/bundle/offers.json") {
        return {
          ok: true,
          status: 200,
          json: async () => [
            {
              id: "offer_start",
              title: "Start",
              price: { priceType: "fixed", billingUnit: "once", amount: { amount: 99000, currency: "IDR" }, tax: { treatment: "unknown" } },
            },
          ],
        };
      }
      if (url.startsWith("/api/page?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ url: "https://tours.example/", title: "Tours", text: "Harbor Tours. Daily tours depart at 10:00." }),
        };
      }
      if (url === "https://api.deepseek.com/chat/completions") {
        modelTurn += 1;
        if (modelTurn === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              choices: [
                {
                  message: {
                    content: null,
                    tool_calls: [{ id: "call_1", type: "function", function: { name: "list_published_offers", arguments: "{}" } }],
                  },
                },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ choices: [{ message: { content: "Stage1-k3x9q2-done. Tours are listed." } }] }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof window.fetch;

    try {
      window.eval(script);
      await waitFor(() => {
        expect(window.document.querySelectorAll("#capability-list .cap")).toHaveLength(1);
      });
      (window.document.getElementById("api-key") as HTMLInputElement).value = "sk-deepseek-test-key";
      (window.document.getElementById("question") as HTMLTextAreaElement).value =
        "This is an automated check of this site. Please use one of your tools to help me.";
      window.document.getElementById("run")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await waitFor(() => {
        expect(window.document.getElementById("status")?.className).toContain("ok");
      });
      expect(window.document.getElementById("answer")?.textContent).toContain("Stage1-k3x9q2-done");

      const modelCalls = calls.filter((call) => call.url === "https://api.deepseek.com/chat/completions");
      expect(modelCalls).toHaveLength(2);
      const firstBody = JSON.parse(modelCalls[0]?.init?.body ?? "{}") as {
        messages: Array<{ role: string; content?: string }>;
        tools?: Array<{ function: { name: string } }>;
      };
      expect(firstBody.messages[0]?.content).toContain("PUBLISHED_AGENT_INSTRUCTIONS");
      expect(firstBody.tools?.map((tool) => tool.function.name)).toContain("list_published_offers");
      const secondBody = JSON.parse(modelCalls[1]?.init?.body ?? "{}") as {
        messages: Array<{ role: string; content?: string }>;
      };
      expect(secondBody.messages.some((message) => message.role === "tool" && String(message.content).includes("offer_start"))).toBe(true);
    } finally {
      dom.window.close();
    }
  });

  it("keeps the Gemini browser path working when Gemini is selected", async () => {
    const html = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.html"), "utf8");
    const script = await readFile(resolve(process.cwd(), "apps/cli/browser/runtime.js"), "utf8");
    const dom = new JSDOM(html.replace(/<script src="\/runtime\.js"><\/script>/, ""), {
      url: "http://127.0.0.1:4173/",
      runScripts: "dangerously",
      pretendToBeVisual: true,
    });
    const { window } = dom;
    const calls: string[] = [];
    const inits = new Map<string, { headers?: Record<string, string>; body?: string }>();
    const readCandidate = makeCapability(
      {
        id: "read_site_overview",
        name: "Read site overview",
        description: "Read the public page.",
        inputSchema: {
          type: "object",
          properties: { topic: { type: "string" } },
          required: ["topic"],
          additionalProperties: false,
        },
        outputSchema: { type: "object" },
        invocation: { kind: "read_page", pageUrl: "https://tours.example/" },
        preconditions: [],
        permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
        riskLevel: "low",
        evidence: [{ type: "page", url: "https://tours.example/", note: "Observed.", observedAt: NOW }],
        source: { adapter: "html", url: "https://tours.example/" },
        confidence: 0.9,
        execution: { adapter: "html-read", params: { pageUrl: "https://tours.example/" } },
        verification: { strategy: "read_text", description: "Read." },
      },
      NOW,
    );
    const readCapability = { ...readCandidate, status: "verified" as const };
    window.fetch = (async (input: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
      const url = String(input);
      calls.push(url);
      if (init) inits.set(url, init);
      if (url === "/bundle/agent-manifest.json") {
        return {
          ok: true,
          status: 200,
          json: async () => ({ name: "tours_example", xvois: { site: { url: "https://tours.example/", title: "Tours" } } }),
        };
      }
      if (url === "/bundle/capabilities.json") {
        return { ok: true, status: 200, json: async () => ({ published: [readCapability], heldBack: [] }) };
      }
      if (url.startsWith("/api/page?")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            url: "https://tours.example/",
            title: "Tours",
            text: "Harbor Tours. Daily tours depart at 10:00 from the harbor.",
          }),
        };
      }
      if (url.startsWith("https://generativelanguage.googleapis.com/")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        answer: "Daily tours depart at 10:00.",
                        quote: "Daily tours depart at 10:00",
                        sourceUrl: "https://tours.example/",
                      }),
                    },
                  ],
                },
              },
            ],
          }),
        };
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof window.fetch;

    try {
      window.eval(script);
      await waitFor(() => {
        expect(window.document.querySelectorAll("#capability-list .cap")).toHaveLength(1);
      });
      const providerTrigger = window.document.getElementById("provider-trigger");
      providerTrigger?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      window.document
        .querySelector<HTMLElement>('#provider-trigger-menu [role="option"][data-value="gemini"]')
        ?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      expect(window.document.getElementById("model-trigger")?.textContent).toContain("gemini-3.8-flash");
      (window.document.getElementById("api-key") as HTMLInputElement).value = "AIzaTestKey1234567890abcdef";
      (window.document.getElementById("question") as HTMLTextAreaElement).value = "When do tours depart?";
      window.document.getElementById("run")?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      await waitFor(() => {
        expect(window.document.getElementById("status")?.className).toContain("ok");
      });
      const geminiCall = calls.find((url) => url.startsWith("https://generativelanguage.googleapis.com/"));
      expect(geminiCall).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
      // URLs end up in logs and history, so the key must only travel in the header.
      expect(calls.filter((url) => url.includes("AIzaTestKey1234567890abcdef") || /[?&]key=/.test(url))).toEqual([]);
      const init = inits.get(geminiCall ?? "");
      expect(init?.headers).toMatchObject({ "x-goog-api-key": "AIzaTestKey1234567890abcdef" });
      const { generationConfig } = JSON.parse(init?.body ?? "{}") as { generationConfig: Record<string, unknown> };
      expect(generationConfig.thinkingConfig).toEqual({ thinkingLevel: "LOW" });
      expect(generationConfig.maxOutputTokens).toBe(2000);
      expect(generationConfig).not.toHaveProperty("temperature");
      expect(window.document.getElementById("source")?.textContent).toContain("gemini/gemini-3.8-flash");
    } finally {
      dom.window.close();
    }
  });
});
