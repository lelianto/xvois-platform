import { XvoisError } from "@xvois/shared";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApi } from "../../lib/server/api.js";

const ORIGIN = "https://xvois.com";
const session = {
  account: { id: "ana", email: "ana@shop.example", createdAt: "2026-12-24T08:00:00.000Z" },
  actor: { kind: "human" as const, accountId: "ana", sessionId: "s", authenticatedAt: 0 },
};

function setup(options: { signedIn?: boolean; limit?: number } = {}) {
  const errors: unknown[] = [];
  const api = createApi({
    publicUrl: ORIGIN,
    sessions: { read: async () => (options.signedIn === false ? undefined : session) },
    onError: (error) => errors.push(error),
    perClient: options.limit ?? 100,
  });
  return { api, errors };
}

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}/api/x`, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { origin: ORIGIN, "content-type": "application/json", ...headers },
  });
const code = async (response: Response) => [response.status, ((await response.json()) as { error: { code: string } }).error.code];

describe("api guard", () => {
  const body = z.strictObject({ name: z.string().max(5) });

  it("passes the checked body and the person on, and never lets a browser keep the answer", async () => {
    const { api } = setup();
    const route = api.signedIn({ body }, async ({ body, session }) => ({ name: body.name, by: session.account.id }));
    const response = await route(post({ name: "Ana" }));
    expect(await response.json()).toEqual({ name: "Ana", by: "ana" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses a request without a session", async () => {
    const { api } = setup({ signedIn: false });
    expect(await code(await api.signedIn({ body }, async () => ({}))(post({ name: "Ana" })))).toEqual([401, "UNAUTHENTICATED"]);
  });

  it.each([
    ["another site", { origin: "https://evil.example" }],
    ["a sibling domain", { origin: "https://shop.xvois.com" }],
    ["a sandboxed frame", { origin: "null" }],
  ])("refuses a change from %s", async (_name, headers) => {
    const { api } = setup();
    let ran = false;
    const route = api.open({ body }, async () => {
      ran = true;
      return {};
    });
    expect(await code(await route(post({ name: "Ana" }, headers)))).toEqual([403, "FORBIDDEN"]);
    expect(ran).toBe(false);
  });

  it("refuses a change that names no origin", async () => {
    const request = new Request(`${ORIGIN}/api/x`, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
    expect(await code(await setup().api.open({}, async () => ({}))(request))).toEqual([403, "FORBIDDEN"]);
  });

  it.each([
    ["a form", post({ name: "Ana" }, { "content-type": "text/plain" }), 415],
    ["broken JSON", post("{"), 400],
    ["an unknown field", post({ name: "Ana", admin: true }), 400],
    ["a body that is too large", post({ name: "x".repeat(40_000) }), 413],
  ])("refuses %s", async (_name, request, status) => {
    expect((await setup().api.open({ body }, async () => ({}))(request)).status).toBe(status);
  });

  it("shows errors that the person can act on, with the problem, and hides the others", async () => {
    const { api, errors } = setup();
    const failing = (error: Error) =>
      api.open({}, async () => {
        throw error;
      })(post({}));
    const known = await failing(
      new XvoisError("DOMAIN_VERIFICATION_FAILED", "No record yet.", { problem: "DNS_NOT_FOUND", token: "secret" }),
    );
    expect(known.status).toBe(422);
    expect(await known.json()).toEqual({
      error: { code: "DOMAIN_VERIFICATION_FAILED", message: "No record yet.", problem: "DNS_NOT_FOUND" },
    });
    const hidden = await failing(new Error("connection string postgres://secret"));
    expect(hidden.status).toBe(500);
    expect(await hidden.text()).not.toContain("secret");
    expect(errors).toHaveLength(1);
  });

  it("slows a client down and says for how long", async () => {
    const { api } = setup({ limit: 1 });
    const route = api.open({}, async () => ({}));
    expect((await route(post({}))).status).toBe(200);
    const slowed = await route(post({}));
    expect(slowed.status).toBe(429);
    expect(Number(slowed.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("lets a handler answer with its own response, for example a redirect", async () => {
    const { api } = setup();
    const route = api.open({}, async () => new Response(null, { status: 303, headers: { location: "/sites" } }));
    expect((await route(new Request(`${ORIGIN}/api/x`))).headers.get("location")).toBe("/sites");
  });
});
