import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, errorText, isSignedOut, needsStepUp } from "@/lib/api-client";

const answer = (response: Response | Error) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      if (response instanceof Error) throw response;
      return response;
    }),
  );
const failure = (path = "/api/x") =>
  api(path).then(
    () => undefined,
    (error: ApiError) => error,
  );

afterEach(() => vi.unstubAllGlobals());

describe("the helper for page routes", () => {
  it("sends JSON and gives the answer back", async () => {
    answer(Response.json({ sent: true }));
    expect(await api("/api/x", { method: "POST", body: { a: 1 } })).toEqual({ sent: true });
    expect(fetch).toHaveBeenCalledWith(
      "/api/x",
      expect.objectContaining({ method: "POST", body: '{"a":1}', headers: { "Content-Type": "application/json" } }),
    );
  });

  it("keeps the code, the message, the problem and the wait of the server", async () => {
    answer(
      Response.json(
        { error: { code: "RATE_LIMITED", message: "Too many requests.", problem: "SLOW" } },
        { status: 429, headers: { "Retry-After": "12" } },
      ),
    );
    expect(await failure()).toMatchObject({ code: "RATE_LIMITED", message: "Too many requests.", problem: "SLOW", status: 429, wait: 12 });
  });

  it("explains a missing connection and an answer that is not from the server", async () => {
    answer(new TypeError("fetch failed"));
    expect(await failure()).toMatchObject({ code: "NETWORK", message: expect.stringContaining("Check your connection") });
    answer(new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(await failure()).toMatchObject({ code: "BAD_ANSWER", status: 502 });
    answer(new Response("<html>ok</html>"));
    expect(await failure()).toMatchObject({ code: "BAD_ANSWER" });
  });

  it("recognizes a missing and an old sign-in, also in the error of another client", () => {
    expect(isSignedOut(new ApiError("UNAUTHENTICATED", "Sign in."))).toBe(true);
    expect(needsStepUp(Object.assign(new Error("x"), { code: "STEP_UP_REQUIRED" }))).toBe(true);
    expect(needsStepUp(new Error("x"))).toBe(false);
    expect(errorText(new Error("secret detail"))).toBe("Something went wrong. Try again later.");
  });
});
