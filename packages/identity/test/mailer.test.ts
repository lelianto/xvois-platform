import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XvoisError } from "@xvois/shared";
import { describe, expect, it, vi } from "vitest";
import { createApiMailer, createMailerFromEnv } from "../src/index.js";

const mail = { to: "ana@shop.example", subject: "Your code for XVOIS", text: "Your code is 123456" };
const API = "https://mail.example/v1/emails";
const local = "http://localhost:3000";
const production = "https://xvois.com";
type Reply = { status: number; body?: unknown } | Error;

function setup(...replies: Reply[]) {
  const calls: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init, body: JSON.parse(String(init.body)) });
    const reply = replies.shift() ?? { status: 500 };
    if (reply instanceof Error) throw reply;
    return Response.json(reply.body ?? { status: "queued" }, { status: reply.status });
  }) as unknown as typeof fetch;
  const mailer = createApiMailer({ url: API, apiKey: "cm_live_id_token", from: "signin@xvois.com", fetch: fetcher, retryDelayMs: 0 });
  return { calls, mailer };
}
const refused = (code: string) => ({ status: "error", error: { code, message: `Bad ${mail.to}` } });

describe("the mail provider", () => {
  it("sends one JSON request with the key of XVOIS", async () => {
    const { calls, mailer } = setup({ status: 202 });
    await mailer.send(mail);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.url).toBe(API);
    expect(call?.init).toMatchObject({ method: "POST", redirect: "error" });
    expect(new Headers(call?.init.headers).get("authorization")).toBe("Bearer cm_live_id_token");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    expect(call?.body).toEqual({
      from: "signin@xvois.com",
      to: [mail.to],
      subject: mail.subject,
      text: mail.text,
      idempotency_key: expect.stringMatching(/^[A-Za-z0-9._:-]{8,128}$/),
    });
  });

  it.each([
    ["a broken connection", new TypeError("fetch failed")],
    ["a server problem", { status: 503 }],
  ])("tries once more after %s, with the same key, so no mail goes out twice", async (_name, reply) => {
    const { calls, mailer } = setup(reply, { status: 202 });
    await mailer.send(mail);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.body).toEqual(calls[0]?.body);
  });

  it("uses a new key for each mail", async () => {
    const { calls, mailer } = setup({ status: 202 }, { status: 202 });
    await mailer.send(mail);
    await mailer.send(mail);
    expect(calls[0]?.body.idempotency_key).not.toBe(calls[1]?.body.idempotency_key);
  });

  it.each([
    [{ status: 403, body: refused("domain_not_verified") }, 1, "403 domain_not_verified"],
    [{ status: 429, body: refused("rate_limit_exceeded") }, 1, "429 rate_limit_exceeded"],
    [{ status: 422, body: refused(`<${mail.to}>`) }, 1, "422"],
    [{ status: 500 }, 2, "500"],
    [new TypeError(`cannot send ${mail.text}`), 2, "no answer"],
  ])("reports %j without the content, the address or the key", async (reply, attempts, reason) => {
    const { calls, mailer } = setup(reply as Reply, reply as Reply);
    const error = (await mailer.send(mail).catch((caught: unknown) => caught)) as XvoisError;
    expect(error).toBeInstanceOf(XvoisError);
    expect(error.message).toContain(reason);
    expect(calls).toHaveLength(attempts);
    const shown = JSON.stringify([error.message, error.details, String(error.cause ?? "")]);
    for (const secret of ["123456", mail.to, "cm_live"]) expect(shown).not.toContain(secret);
  });

  it("does not take the answer to a test key for a sent mail", async () => {
    const { mailer } = setup({ status: 200, body: { status: "validated", delivered: false } });
    await expect(mailer.send(mail)).rejects.toThrow(/test key/);
  });

  it("refuses a subject with a line break", async () => {
    const { calls, mailer } = setup();
    await expect(mailer.send({ ...mail, subject: "Hi\nBcc: x@y.example" })).rejects.toThrow(/subject/);
    expect(calls).toHaveLength(0);
  });
});

describe("createMailerFromEnv", () => {
  it("writes each mail as one JSON file for tests on this computer", async () => {
    const dir = join(await mkdtemp(join(tmpdir(), "xvois-mail-")), "inbox");
    const mailer = createMailerFromEnv({ XVOIS_MAIL_DIR: dir }, local);
    expect(mailer.configured).toBe(true);
    await Promise.all([mailer.send(mail), mailer.send({ ...mail, to: "budi@shop.example" })]);
    const files = await readdir(dir);
    expect(files).toHaveLength(2);
    expect(files.every((name) => name.endsWith(".json"))).toBe(true);
    const mails = await Promise.all(files.map(async (name) => JSON.parse(await readFile(join(dir, name), "utf8"))));
    expect(mails).toContainEqual({ ...mail, at: expect.any(String) });
    await rm(join(dir, ".."), { recursive: true });
  });

  it("refuses the mail folder on a real server", () => {
    const env = { XVOIS_MAIL_DIR: "mails", XVOIS_MAIL_API_KEY: "k", XVOIS_MAIL_FROM: "a@b.example" };
    expect(() => createMailerFromEnv(env, production)).toThrow(/XVOIS_MAIL_DIR/);
    expect(() => createMailerFromEnv({ ...env, K_SERVICE: "web" }, local)).toThrow(/XVOIS_MAIL_DIR/);
  });

  it.each([
    [{}, "XVOIS_MAIL_API_URL and XVOIS_MAIL_API_KEY and XVOIS_MAIL_FROM"],
    [{ XVOIS_MAIL_API_URL: API, XVOIS_MAIL_API_KEY: "k" }, "XVOIS_MAIL_FROM"],
    [{ XVOIS_MAIL_API_URL: API, XVOIS_MAIL_FROM: "signin@xvois.com" }, "XVOIS_MAIL_API_KEY"],
    [{ XVOIS_MAIL_API_KEY: "k", XVOIS_MAIL_FROM: "signin@xvois.com" }, "XVOIS_MAIL_API_URL"],
    [
      { XVOIS_MAIL_API_URL: "http://mail.example/send", XVOIS_MAIL_API_KEY: "k", XVOIS_MAIL_FROM: "signin@xvois.com" },
      "XVOIS_MAIL_API_URL",
    ],
    [{ XVOIS_MAIL_API_URL: API, XVOIS_MAIL_API_KEY: "k", XVOIS_MAIL_FROM: "XVOIS" }, "XVOIS_MAIL_FROM"],
  ])("starts without a mail service and says what is missing when it is used: %j", async (env, missing) => {
    const mailer = createMailerFromEnv(env, production);
    expect(mailer.configured).toBe(false);
    await expect(mailer.send(mail)).rejects.toThrow(
      expect.objectContaining({ code: "CONFIG_ERROR", message: expect.stringContaining(missing) }),
    );
  });

  it("uses the mail provider when all values are set", () => {
    const network = vi.spyOn(globalThis, "fetch");
    const env = { XVOIS_MAIL_API_URL: API, XVOIS_MAIL_API_KEY: "k", XVOIS_MAIL_FROM: "signin@xvois.com" };
    expect(createMailerFromEnv(env, production).configured).toBe(true);
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();
  });
});
