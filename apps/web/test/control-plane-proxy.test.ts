import { describe, expect, it } from "vitest";
import { forwardControlPlaneRequest } from "../lib/control-plane-proxy.js";
import type { ProxyFetchImpl } from "../lib/studio-proxy.js";

const CONTROL_URL = "http://127.0.0.1:4174";

describe("control plane proxy", () => {
  it("rejects bad methods, bad paths, and malformed bodies before calling upstream", async () => {
    const calls: string[] = [];
    const fetchImpl: ProxyFetchImpl = async (url) => {
      calls.push(url);
      return { status: 200, json: async () => ({}) };
    };
    expect(
      await forwardControlPlaneRequest({ method: "DELETE", path: "tasks", token: "t", controlPlaneUrl: CONTROL_URL, fetchImpl }),
    ).toMatchObject({ status: 405, payload: { error: "METHOD_NOT_ALLOWED" } });
    expect(
      await forwardControlPlaneRequest({ method: "GET", path: "../secrets", token: "t", controlPlaneUrl: CONTROL_URL, fetchImpl }),
    ).toMatchObject({ status: 400 });
    expect(
      await forwardControlPlaneRequest({
        method: "POST",
        path: "tasks",
        bodyText: "{bad",
        token: "t",
        controlPlaneUrl: CONTROL_URL,
        fetchImpl,
      }),
    ).toMatchObject({ status: 400, payload: { error: "INVALID_JSON" } });
    expect(
      await forwardControlPlaneRequest({
        method: "POST",
        path: "tasks",
        bodyText: "[]",
        token: "t",
        controlPlaneUrl: CONTROL_URL,
        fetchImpl,
      }),
    ).toMatchObject({ status: 400, payload: { error: "INVALID_ARGUMENTS" } });
    expect(calls).toEqual([]);
  });

  it("forwards the bearer token and body, and maps upstream failures", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: string }> = [];
    const fetchImpl: ProxyFetchImpl = async (url, init) => {
      calls.push({
        url,
        ...(init?.method ? { method: init.method } : {}),
        ...(init?.headers ? { headers: init.headers } : {}),
        ...(init?.body ? { body: init.body } : {}),
      });
      return { status: 200, json: async () => ({ tasks: [] }) };
    };
    const result = await forwardControlPlaneRequest({
      method: "POST",
      path: "consents/consent_1/approve",
      bodyText: JSON.stringify({ actor: "Ada" }),
      token: "xvois_owner_secret",
      controlPlaneUrl: `${CONTROL_URL}/`,
      fetchImpl,
    });
    expect(result).toEqual({ status: 200, payload: { tasks: [] } });
    expect(calls).toEqual([
      {
        url: "http://127.0.0.1:4174/api/consents/consent_1/approve",
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer xvois_owner_secret" },
        body: JSON.stringify({ actor: "Ada" }),
      },
    ]);

    const unreachable = await forwardControlPlaneRequest({
      method: "GET",
      path: "actions",
      token: "xvois_agent_secret",
      controlPlaneUrl: CONTROL_URL,
      fetchImpl: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    expect(unreachable.status).toBe(502);
    expect(unreachable.payload.error).toBe("CONTROL_PLANE_UNAVAILABLE");

    const badUrl = await forwardControlPlaneRequest({
      method: "GET",
      path: "actions",
      token: "t",
      controlPlaneUrl: "not a url",
      fetchImpl,
    });
    expect(badUrl).toMatchObject({ status: 500, payload: { error: "CONFIG_ERROR" } });
  });
});
