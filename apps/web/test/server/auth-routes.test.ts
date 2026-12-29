import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORIGIN = "http://localhost:3000";
let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "xvois-mail-"));
  vi.resetModules();
  vi.stubEnv("K_SERVICE", undefined);
  vi.stubEnv("XVOIS_STORE", "memory");
  vi.stubEnv("XVOIS_PUBLIC_URL", ORIGIN);
  vi.stubEnv("XVOIS_AUTH_SECRET", "test-secret-for-codes-0123456789-abcdef");
  vi.stubEnv("XVOIS_MAIL_DIR", folder);
  for (const name of ["XVOIS_GOOGLE_CLIENT_ID", "XVOIS_GOOGLE_CLIENT_SECRET", "XVOIS_GOOGLE_ISSUER"]) vi.stubEnv(name, undefined);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(folder, { recursive: true });
});

function request(method: string, body?: object, cookie = ""): Request {
  const headers = { origin: ORIGIN, cookie, ...(body ? { "content-type": "application/json" } : {}) };
  return new Request(`${ORIGIN}/api`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
}
const cookieOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
const withId = (id: string) => ({ params: Promise.resolve({ id }) });

describe("the routes with the settings of a server", () => {
  it("signs in with the code from the mail folder, and out again", async () => {
    const email = "ana@shop.example";
    const start = await (await import("@/app/api/auth/email/start/route")).POST(request("POST", { email }));
    expect(await start.json()).toEqual({ sent: true });
    const [file = ""] = await readdir(folder);
    const mail = JSON.parse(await readFile(join(folder, file), "utf8")) as { to: string; text: string };
    expect(mail.to).toBe(email);
    const code = /\b\d{6}\b/.exec(mail.text)?.[0];
    const verify = await import("@/app/api/auth/email/verify/route");
    const signedIn = await verify.POST(request("POST", { email, code }, cookieOf(start)));
    const { account } = (await signedIn.json()) as { account: { email: string } };
    expect(account.email).toBe(email);

    const cookie = cookieOf(signedIn);
    const read = async (route: { GET: (request: Request) => Promise<Response> }) =>
      (await route.GET(request("GET", undefined, cookie))).json();
    expect(await read(await import("@/app/api/auth/session/route"))).toEqual({
      account,
      recent: true,
      methods: { google: false, email: true },
    });
    expect(await read(await import("@/app/api/account/sessions/route"))).toMatchObject({ sessions: [{ current: true }] });
    expect(await read(await import("@/app/api/account/passkeys/route"))).toEqual({ passkeys: [] });
    expect(await read(await import("@/app/api/account/activity/route"))).toMatchObject({ entries: [{}, {}] });
    const adding = await import("@/app/api/account/passkeys/options/route");
    expect(await (await adding.POST(request("POST", {}, cookie))).json()).toMatchObject({ rp: { id: "localhost" } });
    const passkey = await import("@/app/api/account/passkeys/[id]/route");
    expect((await passkey.DELETE(request("DELETE", undefined, cookie), withId("x"))).status).toBe(404);
    const session = await import("@/app/api/account/sessions/[id]/route");
    expect(await (await session.DELETE(request("DELETE", undefined, cookie), withId("others"))).json()).toEqual({ ended: true });
    const signOut = await import("@/app/api/auth/signout/route");
    expect(await (await signOut.POST(request("POST", {}, cookie))).json()).toEqual({ signedOut: true });
    const gone = await import("@/app/api/account/route");
    expect((await gone.DELETE(request("DELETE", undefined, cookie))).status).toBe(401);
  });

  it("starts passkeys, and sends the person back while Google is not set up", async () => {
    const options = await import("@/app/api/auth/passkey/options/route");
    const asked = await options.POST(request("POST", {}));
    expect(await asked.json()).toMatchObject({ rpId: "localhost", userVerification: "required" });
    const verify = await import("@/app/api/auth/passkey/verify/route");
    expect((await verify.POST(request("POST", {}))).status).toBe(400);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const name of ["start", "callback"] as const) {
      const route =
        name === "start" ? await import("@/app/api/auth/google/start/route") : await import("@/app/api/auth/google/callback/route");
      expect((await route.GET(request("GET"))).headers.get("location")).toBe(`${ORIGIN}/signin?problem=GOOGLE_FAILED`);
    }
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it.each([
    ["XVOIS_MAIL_DIR", "mails"],
    ["XVOIS_GOOGLE_ISSUER", "http://127.0.0.1:9"],
  ])("does not start a real server with the test setting %s", async (name, value) => {
    vi.stubEnv("XVOIS_MAIL_DIR", undefined);
    vi.stubEnv("XVOIS_PUBLIC_URL", "https://xvois.com");
    const { getPlatform } = await import("@/lib/server/platform");
    vi.stubEnv(name, value);
    expect(() => getPlatform()).toThrow(name);
    vi.stubEnv(name, undefined);
    expect(getPlatform().signIn.methods).toEqual({ google: false, email: false });
  });
});
