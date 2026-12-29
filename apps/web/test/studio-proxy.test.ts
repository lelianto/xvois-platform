import { describe, expect, it } from "vitest";
import { forwardCompileRequest, type ProxyFetchImpl } from "../lib/studio-proxy.js";

const STUDIO_URL = "http://127.0.0.1:4173";

describe("studio proxy", () => {
  it("rejects malformed JSON, missing URLs, and invalid token types before calling Studio", async () => {
    const calls: string[] = [];
    const fetchImpl: ProxyFetchImpl = async (url) => {
      calls.push(url);
      return { status: 200, json: async () => ({}) };
    };
    expect(await forwardCompileRequest({ bodyText: "{not json", studioUrl: STUDIO_URL, fetchImpl })).toEqual({
      status: 400,
      payload: { error: "INVALID_JSON", message: "Request body must be valid JSON." },
    });
    expect(await forwardCompileRequest({ bodyText: "[]", studioUrl: STUDIO_URL, fetchImpl })).toMatchObject({
      status: 400,
      payload: { error: "INVALID_ARGUMENTS" },
    });
    expect(await forwardCompileRequest({ bodyText: '{"url":"  "}', studioUrl: STUDIO_URL, fetchImpl })).toMatchObject({
      status: 400,
      payload: { error: "INVALID_ARGUMENTS" },
    });
    expect(
      await forwardCompileRequest({ bodyText: `{"url":"https://x.example/${"a".repeat(2100)}"}`, studioUrl: STUDIO_URL, fetchImpl }),
    ).toMatchObject({
      status: 400,
      payload: { error: "INVALID_ARGUMENTS" },
    });
    expect(
      await forwardCompileRequest({ bodyText: '{"url":"https://x.example/","token":42}', studioUrl: STUDIO_URL, fetchImpl }),
    ).toMatchObject({
      status: 400,
      payload: { error: "INVALID_ARGUMENTS" },
    });
    expect(calls).toEqual([]);
  });

  it("forwards only the URL to the Studio API and passes through the bearer token", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
    const payload = { bundleId: "hotel_abc", published: [] };
    const fetchImpl: ProxyFetchImpl = async (url, init) => {
      calls.push({
        url,
        method: init?.method,
        ...(init?.headers ? { headers: init.headers } : {}),
        ...(init?.body ? { body: init.body } : {}),
      });
      return { status: 200, json: async () => payload };
    };
    const result = await forwardCompileRequest({
      bodyText: JSON.stringify({ url: " https://hotel.example/ ", token: "studio-secret", ignored: true }),
      studioUrl: `${STUDIO_URL}/`,
      fetchImpl,
    });
    expect(result).toEqual({ status: 200, payload });
    expect(calls).toEqual([
      {
        url: "http://127.0.0.1:4173/api/compile",
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer studio-secret" },
        body: JSON.stringify({ url: "https://hotel.example/" }),
      },
    ]);

    await forwardCompileRequest({ bodyText: '{"url":"https://hotel.example/"}', studioUrl: STUDIO_URL, fetchImpl });
    expect(calls.at(-1)?.headers).toEqual({ "content-type": "application/json" });
  });

  it("propagates upstream error statuses and maps transport or invalid JSON failures", async () => {
    const upstream = await forwardCompileRequest({
      bodyText: '{"url":"https://hotel.example/"}',
      studioUrl: STUDIO_URL,
      fetchImpl: async () => ({
        status: 429,
        json: async () => ({ error: "COMPILE_BUSY", message: "A compile is already running." }),
      }),
    });
    expect(upstream).toEqual({ status: 429, payload: { error: "COMPILE_BUSY", message: "A compile is already running." } });

    const badJson = await forwardCompileRequest({
      bodyText: '{"url":"https://hotel.example/"}',
      studioUrl: STUDIO_URL,
      fetchImpl: async () => ({
        status: 200,
        json: async () => {
          throw new Error("invalid");
        },
      }),
    });
    expect(badJson.status).toBe(502);
    expect(badJson.payload.error).toBe("UPSTREAM_INVALID_JSON");

    const unreachable = await forwardCompileRequest({
      bodyText: '{"url":"https://hotel.example/"}',
      studioUrl: STUDIO_URL,
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(unreachable.status).toBe(502);
    expect(unreachable.payload.error).toBe("STUDIO_UNAVAILABLE");
    expect(unreachable.payload.message).toContain("Studio");

    const badStudio = await forwardCompileRequest({
      bodyText: '{"url":"https://hotel.example/"}',
      studioUrl: "not a url",
      fetchImpl: async () => ({ status: 200, json: async () => ({}) }),
    });
    expect(badStudio.status).toBe(500);
    expect(badStudio.payload.error).toBe("CONFIG_ERROR");
  });
});
