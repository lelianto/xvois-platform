// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountPage } from "@/components/account/account-page";
import { ADA, fakeApi, refusal, resetFakes, SIGNED_OUT, STEP_UP, signedIn, signedOut } from "./fake-api";

const go = vi.hoisted(() => vi.fn());
const webauthn = vi.hoisted(() => ({ browserSupportsWebAuthn: () => true, startAuthentication: vi.fn(), startRegistration: vi.fn() }));
vi.mock("@simplewebauthn/browser", () => webauthn);
vi.mock("@/components/account/navigate", async (original) => ({ ...(await original<object>()), go }));

const at = "2026-12-20T08:00:00.000Z";
const SESSIONS = [
  { id: "s2", current: false, device: "Safari on iPhone", createdAt: at, lastUsedAt: at },
  { id: "s1", current: true, device: "Chrome on Windows", createdAt: at, lastUsedAt: at },
];
const CLAUDE = {
  id: "g1",
  client: { id: "https://claude.example/client.json", name: "Claude", kind: "assistant" },
  scopes: ["sites:read"],
  domains: "all",
  createdAt: at,
  expiresAt: "2027-03-20T08:00:00.000Z",
  lastUsedAt: at,
};
const NIGHTLY = {
  ...CLAUDE,
  id: "g2",
  client: { id: "agent_1", name: "Nightly check", kind: "agent" },
  scopes: ["sites:read", "sites:pause"],
  domains: ["a.com"],
  lastUsedAt: undefined,
};
const entry = (id: string, action = "session.created") => ({ id, at, accountId: ADA.id, actor: { kind: "human" }, action, result: "ok" });

const base = {
  "GET /api/auth/session": signedIn,
  "GET /api/grants": { grants: [CLAUDE, NIGHTLY] },
  "GET /api/account/passkeys": { passkeys: [] },
  "GET /api/account/sessions": { sessions: SESSIONS },
  "GET /api/account/activity": { entries: [entry("e1")] },
};

const section = (name: string) => within(screen.getByRole("region", { name }));
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  go.mockReset();
  webauthn.startRegistration.mockReset().mockResolvedValue({ id: "new" });
});
afterEach(() => {
  cleanup();
  resetFakes();
});

describe("the account page", () => {
  it("sends people who are not signed in to the sign-in page, also when the session ends later", async () => {
    fakeApi({ "GET /api/auth/session": signedOut });
    render(<AccountPage />);
    await waitFor(() => expect(go).toHaveBeenCalledWith("/signin?next=%2F"));
    cleanup();
    resetFakes();
    go.mockReset();
    fakeApi({ ...base, "GET /api/grants": SIGNED_OUT });
    render(<AccountPage />);
    await waitFor(() => expect(go).toHaveBeenCalledWith("/signin?next=%2F"));
  });

  it("starts with links to its parts, and each one leads somewhere", async () => {
    fakeApi(base);
    render(<AccountPage />);
    const links = within(await screen.findByRole("navigation", { name: "On this page" })).getAllByRole("link");
    expect(links).toHaveLength(5);
    for (const link of links) {
      const target = document.getElementById((link.getAttribute("href") ?? "").slice(1));
      expect(target?.textContent, link.textContent ?? "").toBe(link.textContent);
    }
  });

  it("keeps the other parts when one cannot be loaded", async () => {
    fakeApi({ ...base, "GET /api/account/sessions": [refusal(500, "ACTION_FAILED", "Broken."), { sessions: SESSIONS }] });
    render(<AccountPage />);
    const devices = within(await screen.findByRole("region", { name: "Devices" }));
    expect((await devices.findByRole("alert")).textContent).toContain("Broken.");
    expect(await screen.findByRole("heading", { name: "Claude" })).toBeTruthy();
    fireEvent.click(devices.getByRole("button", { name: "Try again" }));
    expect(await devices.findByText("Chrome on Windows")).toBeTruthy();
  });

  it("signs out one device, and all others", async () => {
    const { calls } = fakeApi({
      ...base,
      "GET /api/account/sessions": [{ sessions: [...SESSIONS, { ...SESSIONS[0], id: "s3", device: "Firefox on Mac" }] }, { sessions: SESSIONS }, { sessions: [SESSIONS[1]] }],
      "DELETE /api/account/sessions/s3": { ended: true },
      "DELETE /api/account/sessions/others": { ended: true },
    });
    render(<AccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out Firefox on Mac" }));
    const said = await screen.findByText("Firefox on Mac is signed out.");
    await waitFor(() => expect(document.activeElement).toBe(said));
    expect(screen.queryByRole("button", { name: "Sign out Chrome on Windows" })).toBeNull();
    press("Sign out all other devices");
    await screen.findByText("All other devices are signed out.");
    expect(screen.queryByText("Safari on iPhone")).toBeNull();
    expect(calls.filter((call) => call.route.startsWith("DELETE")).map((call) => call.url)).toEqual([
      "/api/account/sessions/s3",
      "/api/account/sessions/others",
    ]);
  });

  it("adds and removes a passkey", async () => {
    const passkey = { id: "p1", name: "My laptop", createdAt: at };
    const { sent, calls } = fakeApi({
      ...base,
      "GET /api/account/passkeys": [{ passkeys: [] }, { passkeys: [passkey] }, { passkeys: [] }],
      "POST /api/account/passkeys/options": { challenge: "abc" },
      "POST /api/account/passkeys": { passkey },
      "DELETE /api/account/passkeys/p1": { removed: true },
    });
    render(<AccountPage />);
    await screen.findByText("You have no passkey yet.");
    press("Add a passkey");
    const name = screen.getByLabelText("Name of the passkey");
    await waitFor(() => expect(document.activeElement).toBe(name));
    press("Create passkey");
    expect(screen.getByRole("alert").textContent).toContain("Give the passkey a name");
    fireEvent.change(name, { target: { value: "My laptop" } });
    press("Create passkey");
    await screen.findByText(/My laptop is added/);
    expect(sent("POST /api/account/passkeys")).toEqual([{ response: { id: "new" }, name: "My laptop" }]);
    press("Remove My laptop");
    press("Remove passkey");
    await screen.findByText("My laptop is removed.");
    expect(calls.some((call) => call.route === "DELETE /api/account/passkeys/p1")).toBe(true);
  });

  it("says what each agent may do, and disconnects one after a question", async () => {
    const { calls } = fakeApi({
      ...base,
      "GET /api/grants": [{ grants: [CLAUDE, NIGHTLY] }, { grants: [NIGHTLY] }],
      "DELETE /api/grants/g1": { revoked: true },
    });
    render(<AccountPage />);
    await screen.findByRole("heading", { name: "Claude" });
    const agents = section("Agents with access");
    expect(agents.getByText("Assistant from claude.example")).toBeTruthy();
    expect(agents.getByText("All your sites, also ones you add later")).toBeTruthy();
    expect(agents.getByText("a.com")).toBeTruthy();
    expect(agents.getByText("Not used yet")).toBeTruthy();
    expect(agents.queryByRole("button", { name: "New secret for Claude" })).toBeNull();
    press("Disconnect Claude");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(calls.some((call) => call.route.startsWith("DELETE"))).toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    press("Disconnect Claude");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    await screen.findByText("Claude is disconnected.");
    expect(screen.queryByRole("heading", { name: "Claude" })).toBeNull();
  });

  it("registers an agent with the least rights and shows its secret once", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    const { sent } = fakeApi({
      ...base,
      "GET /api/grants": [{ grants: [] }, { grants: [NIGHTLY] }],
      "GET /api/sites": { sites: [{ domain: "a.com", name: "A" }, { domain: "b.com", name: "B" }] },
      "POST /api/grants/agents": { grant: NIGHTLY, clientId: "agent_1", clientSecret: "s3cret" },
    });
    render(<AccountPage />);
    await screen.findByText(/No agent has access/);
    press("Add your own agent");
    fireEvent.change(screen.getByLabelText(/Name of the agent/), { target: { value: "Nightly check" } });
    await screen.findByLabelText(/a\.com/);
    press("Add agent");
    expect(screen.getByRole("alert").textContent).toContain("Choose at least one site");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText(/a\.com/)));
    fireEvent.click(screen.getByLabelText(/a\.com/));
    press("Add agent");
    const title = await screen.findByRole("heading", { name: "Copy the secret of Nightly check now" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    expect(sent("POST /api/grants/agents")).toEqual([{ name: "Nightly check", scopes: ["sites:read"], domains: ["a.com"] }]);
    expect(screen.getByText("s3cret")).toBeTruthy();
    press("Copy: Secret");
    await screen.findByRole("button", { name: "Copied: Secret" });
    expect(writeText).toHaveBeenCalledWith("s3cret");
    press("I have saved it");
    expect(screen.queryByText("s3cret")).toBeNull();
  });

  it("makes a new secret after the person confirmed who they are", async () => {
    fakeApi({
      ...base,
      "POST /api/grants/g2/rotate": [STEP_UP, { clientSecret: "fresh" }],
      "POST /api/auth/email/start": { sent: true },
      "POST /api/auth/email/verify": { account: ADA },
    });
    render(<AccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "New secret for Nightly check" }));
    press("Make new secret");
    await screen.findByRole("dialog", { name: "Confirm that it is you" });
    press("Email me a code");
    fireEvent.change(await screen.findByLabelText("6-digit code"), { target: { value: "123456" } });
    press("Confirm");
    expect(await screen.findByText("fresh")).toBeTruthy();
    expect(screen.getByText("agent_1")).toBeTruthy();
  });

  it("shows older activity on request, until there is none", async () => {
    const { calls } = fakeApi({
      ...base,
      "GET /api/account/activity": [
        { entries: Array.from({ length: 10 }, (_, index) => entry(`e${index}`)) },
        { entries: [entry("old", "account.created")] },
        { entries: [] },
      ],
    });
    render(<AccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Show older entries" }));
    expect(await screen.findByText("You created this account.")).toBeTruthy();
    press("Show older entries");
    expect(await screen.findByText("There are no older entries.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Show older entries" })).toBeNull();
    expect(calls.filter((call) => call.url.includes("before=")).map((call) => call.url.split("before=")[1])).toEqual(["e9", "old"]);
  });

  it("deletes the account only after a clear warning", async () => {
    const { calls } = fakeApi({ ...base, "GET /api/auth/session": [signedIn, signedOut], "DELETE /api/account": { deleted: true } });
    render(<AccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete account" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/Nobody can bring it back/)).toBeTruthy();
    expect(dialog.getByText(/agents go offline at once/)).toBeTruthy();
    expect(calls.some((call) => call.route === "DELETE /api/account")).toBe(false);
    fireEvent.click(dialog.getByRole("button", { name: "Delete my account" }));
    const line = await screen.findByText(/your sites are no longer on XVOIS/);
    await waitFor(() => expect(document.activeElement).toBe(line));
    await waitFor(() => expect(calls.filter((call) => call.route === "GET /api/auth/session")).toHaveLength(2));
    expect(go).not.toHaveBeenCalled();
  });

  it("signs out", async () => {
    fakeApi({ ...base, "POST /api/auth/signout": { signedOut: true } });
    render(<AccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/"));
  });
});
