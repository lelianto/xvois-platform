// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignIn } from "@/components/account/sign-in";
import { ADA, fakeApi, refusal, resetFakes, signedIn, signedOut } from "./fake-api";

const go = vi.hoisted(() => vi.fn());
const webauthn = vi.hoisted(() => ({ browserSupportsWebAuthn: vi.fn(() => true), startAuthentication: vi.fn(), startRegistration: vi.fn() }));
vi.mock("@simplewebauthn/browser", () => webauthn);
vi.mock("@/components/account/navigate", async (original) => ({ ...(await original<object>()), go }));

beforeEach(() => {
  go.mockReset();
  webauthn.startAuthentication.mockReset();
  webauthn.browserSupportsWebAuthn.mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  resetFakes();
});

const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

async function toCode() {
  await screen.findByLabelText("Email address");
  type("Email address", " ada@example.com ");
  press("Email me a code");
  return screen.findByLabelText("6-digit code");
}

describe("the sign-in page", () => {
  it("says that new and returning people use the same page, and offers Google only when it is set up", async () => {
    fakeApi({ "GET /api/auth/session": { ...signedOut, methods: { google: false, email: true } } });
    render(<SignIn next="/sites" />);
    expect(screen.getByText(/New here or coming back/)).toBeTruthy();
    expect(screen.getByText("Getting the ways to sign in...")).toBeTruthy();
    await screen.findByLabelText("Email address");
    expect(screen.queryByRole("link", { name: "Continue with Google" })).toBeNull();
  });

  it("is a part of making an agent for somebody who wants to keep a preview, with a way back that saves nothing", async () => {
    window.sessionStorage.setItem("xvois.site-to-create", "p1");
    fakeApi({ "GET /api/auth/session": signedOut });
    render(<SignIn next="/sites/new?preview=p1" />);
    await screen.findByLabelText("Email address");
    expect(screen.getByRole("heading", { level: 1, name: "Sign in to keep your agent" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Steps" }).querySelector("[aria-current=step]")?.textContent).toContain("Preview");
    const back = screen.getByRole("link", { name: "Back to your preview" });
    expect(back.getAttribute("href")).toBe("/sites/new?preview=p1");
    back.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(back);
    expect(window.sessionStorage.getItem("xvois.site-to-create")).toBeNull();

    cleanup();
    render(<SignIn next="/sites" />);
    expect(screen.getByRole("heading", { level: 1, name: "Sign in" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
  });

  it("sends the page to come back to with Google", async () => {
    fakeApi({ "GET /api/auth/session": signedOut });
    render(<SignIn next="/oauth/authorize?a=1&b=2" />);
    const link = await screen.findByRole("link", { name: "Continue with Google" });
    expect(link.getAttribute("href")).toBe("/api/auth/google/start?next=%2Foauth%2Fauthorize%3Fa%3D1%26b%3D2");
  });

  it("signs in with an email code, also when the code is pasted with a space", async () => {
    const { sent } = fakeApi({
      "GET /api/auth/session": signedOut,
      "POST /api/auth/email/start": { sent: true },
      "POST /api/auth/email/verify": { account: ADA },
    });
    render(<SignIn next="/account" />);
    const code = await toCode();
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect(code.getAttribute("autocomplete")).toBe("one-time-code");
    expect(code.getAttribute("maxlength")).toBeNull();
    expect(screen.getByText(/We sent a code to ada@example.com/).getAttribute("role")).toBe("status");
    expect(screen.queryByRole("link", { name: "Continue with Google" })).toBeNull();
    type("6-digit code", "123 456");
    press("Sign in");
    await waitFor(() => expect(go).toHaveBeenCalledWith("/account"));
    expect(sent("POST /api/auth/email/start")).toEqual([{ email: "ada@example.com" }]);
    expect(sent("POST /api/auth/email/verify")).toEqual([{ email: "ada@example.com", code: "123456" }]);
  });

  it("asks for a full address before it sends anything", async () => {
    const { sent } = fakeApi({ "GET /api/auth/session": signedOut });
    render(<SignIn next="/account" />);
    const email = await screen.findByLabelText("Email address");
    type("Email address", "ada");
    press("Email me a code");
    expect(screen.getByRole("alert").textContent).toContain("full email address");
    await waitFor(() => expect(document.activeElement).toBe(email));
    expect(sent("POST /api/auth/email/start")).toEqual([]);
  });

  it.each([
    ["CODE_WRONG", "newest email", /Send a new code in \d+ s/],
    ["CODE_EXPIRED", "too old", "Send a new code"],
    ["TOO_MANY_TRIES", "Too many wrong codes", "Send a new code"],
  ])("says what to do after %s", async (problem, text, button) => {
    fakeApi({
      "GET /api/auth/session": signedOut,
      "POST /api/auth/email/start": { sent: true },
      "POST /api/auth/email/verify": refusal(422, "VALIDATION_FAILED", "No.", problem),
    });
    render(<SignIn next="/account" />);
    const code = await toCode();
    type("6-digit code", "111111");
    press("Sign in");
    expect((await screen.findByRole("alert")).textContent).toContain(text);
    await waitFor(() => expect(document.activeElement).toBe(code));
    expect(screen.getByRole("button", { name: button })).toBeTruthy();
    expect(go).not.toHaveBeenCalled();
  });

  it("shows how long to wait before a new code", async () => {
    const { sent } = fakeApi({ "GET /api/auth/session": signedOut, "POST /api/auth/email/start": { sent: true } });
    render(<SignIn next="/account" />);
    await screen.findByLabelText("Email address");
    vi.useFakeTimers();
    type("Email address", "ada@example.com");
    press("Email me a code");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole("button", { name: "Send a new code in 30 s" })).toHaveProperty("disabled", true);
    for (let second = 0; second < 30; second++) await act(() => vi.advanceTimersByTimeAsync(1_000));
    press("Send a new code");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(sent("POST /api/auth/email/start")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Send a new code in 30 s" })).toBeTruthy();
  });

  it("signs in with a passkey, and explains when none was used", async () => {
    const { sent } = fakeApi({
      "GET /api/auth/session": signedOut,
      "POST /api/auth/passkey/options": { challenge: "abc" },
      "POST /api/auth/passkey/verify": { account: ADA },
    });
    webauthn.startAuthentication.mockRejectedValueOnce(new DOMException("no", "NotAllowedError")).mockResolvedValueOnce({ id: "key" });
    render(<SignIn next="/account" />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in with a passkey" }));
    expect((await screen.findByRole("alert")).textContent).toContain("No passkey was used");
    press("Sign in with a passkey");
    await waitFor(() => expect(go).toHaveBeenCalledWith("/account"));
    expect(webauthn.startAuthentication).toHaveBeenCalledWith({ optionsJSON: { challenge: "abc" } });
    expect(sent("POST /api/auth/passkey/verify")).toEqual([{ response: { id: "key" } }]);
  });

  it.each([
    ["GOOGLE_CANCELLED", "You left Google"],
    ["GOOGLE_FAILED", "Google could not tell us"],
    ["EMAIL_NEEDS_CODE", "we send you a code"],
    ["constructor", "The sign-in did not work"],
  ])("explains the problem %s from Google", async (problem, text) => {
    fakeApi({ "GET /api/auth/session": signedOut });
    render(<SignIn next="/account" problem={problem} />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(text);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    await screen.findByLabelText("Email address");
    expect(screen.queryByRole("link", { name: "Continue with Google" }) === null).toBe(problem === "EMAIL_NEEDS_CODE");
  });

  it("offers to try again when the server cannot be reached, and says when sign-in is off", async () => {
    fakeApi({
      "GET /api/auth/session": [
        refusal(500, "ACTION_FAILED", "Something went wrong. Try again later."),
        { recent: false, methods: { google: false, email: false } },
      ],
    });
    render(<SignIn next="/account" />);
    fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/Signing in is not available right now/)).toBeTruthy();
  });

  it("does not ask a signed-in person again", async () => {
    fakeApi({ "GET /api/auth/session": [signedIn, signedOut], "POST /api/auth/signout": { signedOut: true } });
    render(<SignIn next="/account" />);
    expect(await screen.findByText("ada@example.com")).toBeTruthy();
    press("Use another account");
    expect(await screen.findByLabelText("Email address")).toBeTruthy();
  });
});
