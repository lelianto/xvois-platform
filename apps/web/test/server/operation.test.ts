import { XvoisError } from "@xvois/shared";
import { MemoryStore, type Store } from "@xvois/store";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHealth } from "../../lib/server/health.js";
import { logError } from "../../lib/server/log.js";
import { createStoreLedger } from "../../lib/server/model-spend.js";
import { checkStartup } from "../../lib/server/startup.js";

const usage = (costUsd: number) => ({ model: "m", inputTokens: 1, outputTokens: 1, costUsd });

describe("model spend in the shared store", () => {
  const setup = () => {
    const clock = { now: Date.parse("2026-12-24T08:00:00Z") };
    const store = new MemoryStore();
    const make = (disabled = false) => createStoreLedger({ store, budgetUsd: 1, disabled, now: () => clock.now });
    return { clock, make };
  };

  it("counts what all servers spend together, also calls that still run", async () => {
    const { make } = setup();
    const [one, two] = [make(), make()];
    const first = await one.reserve(0.6);
    await expect(two.reserve(0.6)).rejects.toMatchObject({ code: "AI_BUDGET_EXCEEDED" });
    await one.settleReservation(first.reservationId, usage(0.1));
    const second = await two.reserve(0.6);
    await two.releaseReservation(second.reservationId);
    const third = await two.reserve(0.9);
    await two.settleReservation(third.reservationId, usage(0.9));
    await expect(one.reserve(0.001)).rejects.toMatchObject({ code: "AI_BUDGET_EXCEEDED" });
  });

  it("lets only as many through at the same moment as the budget allows", async () => {
    const { make } = setup();
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => make().reserve(0.3)));
    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(3);
  });

  it("frees the money of a server that crashed, and starts again next month", async () => {
    const { clock, make } = setup();
    await make().reserve(1);
    clock.now += 10 * 60_000;
    const { reservationId } = await make().reserve(1);
    await make().settleReservation(reservationId, usage(1));
    clock.now = Date.parse("2027-01-01T00:00:00Z");
    await make().reserve(1);
  });

  it("stops at once with the kill switch", async () => {
    await expect(setup().make(true).reserve(0)).rejects.toMatchObject({ code: "AI_DISABLED" });
  });
});

describe("log", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes one line that Cloud Logging reads, without the details of an error", () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: string) => void lines.push(line));
    const error = new XvoisError("CONFIG_ERROR", "Not set\nup.", { token: "secret-value", reason: "status 500" });
    logError("sign-in failed", error, { K_SERVICE: "xvois-web" });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(lines[0]).not.toContain("secret-value");
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({ severity: "ERROR", code: "CONFIG_ERROR", reason: "status 500" });
    expect(JSON.parse(lines[0] ?? "").message).toContain("sign-in failed: XvoisError: Not set");
  });
});

describe("health", () => {
  it("says so when the store does not answer, without the reason, and does not ask it every time", async () => {
    let reads = 0;
    let broken = false;
    const clock = { now: 0 };
    const store = {
      get: async () => {
        reads += 1;
        if (broken) throw new Error("secret host unreachable");
        return undefined;
      },
    } as unknown as Store;
    const errors: unknown[] = [];
    const health = createHealth({ store: () => store, now: () => clock.now, onError: (error) => errors.push(error) });
    expect((await health()).status).toBe(200);
    broken = true;
    expect((await health()).status).toBe(200);
    expect(reads).toBe(1);
    clock.now += 10_000;
    const down = await health();
    expect(down.status).toBe(503);
    expect(await down.text()).toBe('{"status":"unavailable"}');
    expect(errors).toHaveLength(1);
  });

  it("does not wait forever", async () => {
    const store = { get: () => new Promise(() => undefined) } as unknown as Store;
    expect((await createHealth({ store: () => store, timeoutMs: 20, onError: () => undefined })()).status).toBe(503);
  });
});

describe("start of the server", () => {
  const live = { K_SERVICE: "xvois-web", XVOIS_STORE: "firestore", XVOIS_FIRESTORE_DATABASE: "db", XVOIS_AUTH_SECRET: "x".repeat(32) };

  it.each([
    ["XVOIS_MAIL_DIR", "/tmp/mail"],
    ["XVOIS_GOOGLE_ISSUER", "https://evil.example"],
    ["XVOIS_TEST_DNS_FILE", "dns.json"],
    ["XVOIS_ALLOW_LOOPBACK_SITES", "true"],
    ["XVOIS_OAUTH_LOCAL_CLIENTS", "1"],
  ])("refuses the aid for tests %s on a real server", (name, value) => {
    expect(() => checkStartup({ ...live, [name]: value })).toThrow(expect.objectContaining({ code: "CONFIG_ERROR" }));
    expect(() => checkStartup({ [name]: value })).toThrow(expect.objectContaining({ code: "CONFIG_ERROR" }));
  });

  it("names what is off, and never a value", () => {
    const off = checkStartup(live);
    expect(off.join("\n")).toMatch(/Google[\s\S]*XVOIS_GOOGLE_CLIENT_ID/);
    expect(off.join("\n")).toMatch(/XVOIS_MAIL_API_KEY/);
    expect(off.join("\n")).not.toContain("x".repeat(32));
    expect(
      checkStartup({
        ...live,
        XVOIS_GOOGLE_CLIENT_ID: "a",
        XVOIS_GOOGLE_CLIENT_SECRET: "b",
        XVOIS_MAIL_API_URL: "https://mail.example/send",
        XVOIS_MAIL_API_KEY: "c",
        XVOIS_MAIL_FROM: "login@xvois.com",
        XVOIS_SELLER_MASTER_KEY: "d",
        XVOIS_JOB_TOKEN: "e".repeat(32),
        XVOIS_OPERATOR_TOKEN: "f".repeat(32),
        XVOIS_OPERATOR_EMAIL: "ops@xvois.com",
      }),
    ).toEqual([]);
  });

  it("says that a store in memory loses accounts, and that a wrong one is an error", () => {
    expect(checkStartup({ XVOIS_PUBLIC_URL: "http://localhost:3000" }).join("\n")).toContain("XVOIS_STORE");
    expect(checkStartup({ ...live, XVOIS_STORE: "memory" }).join("\n")).toContain("firestore");
  });
});
