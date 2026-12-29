// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useStepUp } from "@/components/account/step-up";
import { ADA, fakeApi, refusal, resetFakes, signedIn, signedOut } from "./fake-api";

const go = vi.hoisted(() => vi.fn());
const webauthn = vi.hoisted(() => ({ browserSupportsWebAuthn: () => true, startAuthentication: vi.fn(), startRegistration: vi.fn() }));
vi.mock("@simplewebauthn/browser", () => webauthn);
vi.mock("@/components/account/navigate", async (original) => ({ ...(await original<object>()), go }));

const action = vi.fn();
const old = () => Object.assign(new Error("Confirm"), { code: "STEP_UP_REQUIRED" });

function Example() {
  const { run, dialog } = useStepUp();
  const [text, setText] = useState("");
  const start = () =>
    run(action).then(
      (result) => setText(result.done ? `done ${result.value}` : "cancelled"),
      (error) => setText(`failed ${error.message}`),
    );
  return (
    <>
      <button type="button" onClick={start}>
        Remove
      </button>
      <output>{text}</output>
      {dialog}
    </>
  );
}

function open() {
  render(<Example />);
  const button = screen.getByRole("button", { name: "Remove" });
  button.focus();
  fireEvent.click(button);
  return button;
}

const PASSKEY = { id: "p", name: "Laptop", createdAt: ADA.createdAt };

beforeEach(() => {
  go.mockReset();
  action.mockReset();
  webauthn.startAuthentication.mockReset().mockResolvedValue({ id: "key" });
});
afterEach(() => {
  cleanup();
  resetFakes();
});

describe("confirming who it is", () => {
  it("stays out of the way when the sign-in is recent, and passes other errors on", async () => {
    action.mockResolvedValueOnce("a").mockRejectedValueOnce(new Error("broken"));
    open();
    expect(await screen.findByText("done a")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(await screen.findByText("failed broken")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("signs in with an email code to the known address, then repeats the action", async () => {
    action.mockRejectedValueOnce(old()).mockResolvedValueOnce("b");
    const { sent } = fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/account/passkeys": { passkeys: [] },
      "POST /api/auth/email/start": { sent: true },
      "POST /api/auth/email/verify": { account: ADA },
    });
    const button = open();
    expect(await screen.findByRole("dialog", { name: "Confirm that it is you" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use a passkey" })).toBeNull();
    expect(screen.queryByLabelText("Email address")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Email me a code" }));
    const code = await screen.findByLabelText("6-digit code");
    await waitFor(() => expect(document.activeElement).toBe(code));
    fireEvent.change(code, { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("done b")).toBeTruthy();
    expect(sent("POST /api/auth/email/start")).toEqual([{ email: ADA.email }]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("signs in with a passkey when there is one", async () => {
    action.mockRejectedValueOnce(old()).mockResolvedValueOnce("c");
    fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/account/passkeys": { passkeys: [PASSKEY] },
      "POST /api/auth/passkey/options": { challenge: "x" },
      "POST /api/auth/passkey/verify": { account: ADA },
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Use a passkey" }));
    expect(await screen.findByText("done c")).toBeTruthy();
  });

  it("never runs the action for another account", async () => {
    action.mockRejectedValue(old());
    fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/account/passkeys": { passkeys: [PASSKEY] },
      "POST /api/auth/passkey/options": { challenge: "x" },
      "POST /api/auth/passkey/verify": { account: { ...ADA, id: "acc_bob", email: "bob@example.com" } },
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Use a passkey" }));
    expect(await screen.findByText("bob@example.com")).toBeTruthy();
    expect(action).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Open the page again" }));
    expect(go).toHaveBeenCalledWith("/");
  });

  it("does nothing when the person cancels", async () => {
    action.mockRejectedValue(old());
    fakeApi({ "GET /api/auth/session": signedIn, "GET /api/account/passkeys": { passkeys: [] } });
    const button = open();
    await screen.findByRole("dialog");
    // Google does not make a sign-in recent, so offering it would send people in a circle.
    expect(screen.queryByRole("link", { name: "Continue with Google" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("cancelled")).toBeTruthy();
    expect(action).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("explains a passkey of another account, which the server refuses", async () => {
    action.mockRejectedValue(old());
    fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/account/passkeys": { passkeys: [PASSKEY] },
      "POST /api/auth/passkey/options": { challenge: "x" },
      "POST /api/auth/passkey/verify": refusal(409, "CONFLICT", "Sign out first.", "OTHER_ACCOUNT"),
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Use a passkey" }));
    expect((await screen.findByRole("alert")).textContent).toContain("belongs to another account");
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("starts a new session when there is only Google", async () => {
    action.mockRejectedValue(old());
    const { sent } = fakeApi({
      "GET /api/auth/session": { ...signedIn, methods: { google: true, email: false } },
      "GET /api/account/passkeys": { passkeys: [] },
      "POST /api/auth/signout": { signedOut: true },
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Sign out and sign in again" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/signin?next=%2F"));
    expect(sent("POST /api/auth/signout")).toHaveLength(1);
  });

  it("goes to the sign-in page when nobody is signed in any more", async () => {
    action.mockRejectedValue(old());
    fakeApi({ "GET /api/auth/session": signedOut, "GET /api/account/passkeys": { passkeys: [] } });
    open();
    await waitFor(() => expect(go).toHaveBeenCalledWith("/signin?next=%2F"));
  });
});
