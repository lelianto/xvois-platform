import { vi } from "vitest";
import { forgetSession, type SessionInfo } from "@/components/account/session";

export interface Call {
  route: string;
  url: string;
  body: unknown;
}

type Answer = object | ((call: Call) => object | Promise<object>);

/** Stands in for the server. Keys are `METHOD /path`, without the query. A list gives one answer per call, then the last one. */
export function fakeApi(routes: Record<string, Answer | Answer[]>) {
  const calls: Call[] = [];
  const seen = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const route = `${init.method ?? "GET"} ${url.split("?")[0]}`;
      const call: Call = { route, url, body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const found = routes[route];
      if (!found) throw new Error(`No answer for ${route}`);
      const index = seen.get(route) ?? 0;
      seen.set(route, index + 1);
      const answer = Array.isArray(found) ? (found[Math.min(index, found.length - 1)] as Answer) : found;
      const result = typeof answer === "function" ? await (answer as (call: Call) => object)(call) : answer;
      return result instanceof Response ? result.clone() : Response.json(result);
    }),
  );
  return { calls, sent: (route: string) => calls.filter((call) => call.route === route).map((call) => call.body) };
}

export function refusal(status: number, code: string, message: string, problem?: string, headers?: Record<string, string>): Response {
  return Response.json({ error: { code, message, ...(problem ? { problem } : {}) } }, { status, headers });
}

export const STEP_UP = refusal(403, "STEP_UP_REQUIRED", "Confirm that it is you to continue.");
export const SIGNED_OUT = refusal(401, "UNAUTHENTICATED", "Sign in to continue.");

export const ADA = { id: "acc_ada", email: "ada@example.com", createdAt: "2026-12-01T08:00:00.000Z" };
export const signedIn: SessionInfo = { account: ADA, recent: true, methods: { google: true, email: true } };
export const signedOut: SessionInfo = { recent: false, methods: { google: true, email: true } };

export function resetFakes() {
  forgetSession();
  vi.unstubAllGlobals();
  vi.useRealTimers();
}

/** jsdom has the dialog element but not its methods. Escape and the kept focus are checked in a real browser. */
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.open = true;
  this.querySelector<HTMLElement>("button, a, input")?.focus();
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.open = false;
};
