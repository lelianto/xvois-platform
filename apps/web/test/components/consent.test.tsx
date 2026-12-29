// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Consent } from "@/components/account/consent";
import { ADA, fakeApi, refusal, resetFakes, SIGNED_OUT, STEP_UP, signedIn } from "./fake-api";

const go = vi.hoisted(() => vi.fn());
vi.mock("@/components/account/navigate", async (original) => ({ ...(await original<object>()), go }));

const QUERY = "client_id=https%3A%2F%2Fclaude.example%2Fclient.json&state=a+b";
const REQUEST = {
  client: { id: "https://claude.example/client.json", name: "Claude", host: "claude.example" },
  scopes: [
    { scope: "sites:read", text: "See your sites" },
    { scope: "sites:pause", text: "Take an agent offline" },
  ],
  redirectHost: "claude.example",
  sites: [
    { domain: "a.com", name: "A" },
    { domain: "b.com", name: "B" },
  ],
};
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  go.mockReset();
  window.history.replaceState(null, "", `/oauth/authorize?${QUERY}`);
});
afterEach(() => {
  cleanup();
  resetFakes();
  window.history.replaceState(null, "", "/");
});

describe("the consent page", () => {
  it("shows the proven address, the claimed name, the rights and their limits", async () => {
    const { calls } = fakeApi({ "GET /api/auth/session": signedIn, "GET /api/oauth/request": REQUEST });
    render(<Consent />);
    expect(await screen.findByRole("heading", { name: "claude.example" })).toBeTruthy();
    expect(screen.getByText("Address checked")).toBeTruthy();
    expect(screen.getByText(/It calls itself/).textContent).toContain("XVOIS cannot check this name");
    expect(screen.getByText("Take an agent offline")).toBeTruthy();
    expect(screen.getByText(/It can never approve content or prices/)).toBeTruthy();
    expect(screen.getByText(/For 90 days/)).toBeTruthy();
    expect(calls[0]?.url).toBe(`/api/oauth/request?${QUERY}`);
  });

  it("allows only the chosen sites, and follows the address of the server", async () => {
    const { sent } = fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/oauth/request": REQUEST,
      "POST /api/oauth/decision": { redirectTo: "https://claude.example/back?code=1" },
    });
    render(<Consent />);
    await screen.findByRole("heading", { name: "claude.example" });
    press("Allow");
    expect(screen.getByRole("alert").textContent).toContain("Choose at least one site");
    expect(sent("POST /api/oauth/decision")).toEqual([]);
    fireEvent.click(screen.getByLabelText(/b\.com/));
    press("Allow");
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://claude.example/back?code=1"));
    expect(sent("POST /api/oauth/decision")).toEqual([
      { query: QUERY, approve: true, scopes: ["sites:read", "sites:pause"], domains: ["b.com"] },
    ]);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Claude is connected" })));
  });

  it("can allow all sites", async () => {
    const { sent } = fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/oauth/request": REQUEST,
      "POST /api/oauth/decision": { redirectTo: "https://claude.example/back" },
    });
    render(<Consent />);
    fireEvent.click(await screen.findByLabelText("All my sites"));
    press("Allow");
    await waitFor(() => expect(sent("POST /api/oauth/decision")).toMatchObject([{ domains: "all" }]));
  });

  it("refuses without giving anything, after confirming who it is when the server asks", async () => {
    const { sent } = fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/oauth/request": REQUEST,
      "GET /api/account/passkeys": { passkeys: [] },
      "POST /api/oauth/decision": [STEP_UP, { redirectTo: "https://claude.example/back?error=access_denied" }],
      "POST /api/auth/email/start": { sent: true },
      "POST /api/auth/email/verify": { account: ADA },
    });
    render(<Consent />);
    await screen.findByRole("heading", { name: "claude.example" });
    press("Refuse");
    fireEvent.click(await screen.findByRole("button", { name: "Email me a code" }));
    fireEvent.change(await screen.findByLabelText("6-digit code"), { target: { value: "123456" } });
    press("Confirm");
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://claude.example/back?error=access_denied"));
    expect(sent("POST /api/oauth/decision")[1]).toEqual({ query: QUERY, approve: false, scopes: [], domains: [] });
  });

  it("shows a bad request here and goes nowhere", async () => {
    fakeApi({
      "GET /api/auth/session": signedIn,
      "GET /api/oauth/request": refusal(422, "VALIDATION_FAILED", "The return address is not one of this assistant.", "REDIRECT_URI"),
    });
    render(<Consent />);
    const title = await screen.findByRole("heading", { name: "This request does not work" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(screen.getByText("The return address is not one of this assistant.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
    expect(go).not.toHaveBeenCalled();
  });

  it("goes to the sign-in page and comes back with the same request", async () => {
    fakeApi({ "GET /api/auth/session": signedIn, "GET /api/oauth/request": SIGNED_OUT });
    render(<Consent />);
    await waitFor(() => expect(go).toHaveBeenCalledWith(`/signin?next=${encodeURIComponent(`/oauth/authorize?${QUERY}`)}`));
  });

  it("warns when the answer goes to this computer or to another address", async () => {
    fakeApi({ "GET /api/auth/session": signedIn, "GET /api/oauth/request": { ...REQUEST, redirectHost: "127.0.0.1:5123" } });
    render(<Consent />);
    expect(await screen.findByText(/any program here could ask in this name/)).toBeTruthy();
    expect(screen.queryByText("Address checked")).toBeNull();
    cleanup();
    fakeApi({ "GET /api/auth/session": signedIn, "GET /api/oauth/request": { ...REQUEST, redirectHost: "other.example" } });
    render(<Consent />);
    expect((await screen.findByText("other.example")).parentElement?.textContent).toContain("which is another address");
  });
});
