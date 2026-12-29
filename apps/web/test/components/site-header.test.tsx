// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SiteHeader } from "@/components/site-header";
import { fakeApi, refusal, resetFakes, signedIn, signedOut } from "./fake-api";

const place = vi.hoisted(() => ({ pathname: "/quote-desk" }));
vi.mock("next/navigation", () => ({ usePathname: () => place.pathname }));

const LOCAL_TOOLS = ["/provider", "/actions"];
const labels = () => screen.getAllByRole("link").map((link) => link.textContent);

afterEach(() => {
  cleanup();
  resetFakes();
  place.pathname = "/quote-desk";
});

it("marks the quote page of a seller as the place of its link", async () => {
  fakeApi({ "GET /api/auth/session": signedOut });
  place.pathname = "/agents/acmemail.example/quote";
  const { rerender } = render(<SiteHeader hidden={LOCAL_TOOLS} />);
  // An answer that is still on its way would end up in the next test.
  await screen.findByRole("link", { name: "Sign in" });
  const current = () => screen.getByRole("link", { name: "Get a quote" }).getAttribute("aria-current");
  expect(current()).toBe("page");
  place.pathname = "/agents/acmemail.example";
  rerender(<SiteHeader hidden={[...LOCAL_TOOLS]} />);
  expect(current()).toBeNull();
});

describe("the end of the bar", () => {
  it("is empty until it is known who is there, then shows the way in", async () => {
    fakeApi({ "GET /api/auth/session": signedOut });
    render(<SiteHeader hidden={LOCAL_TOOLS} />);
    expect(labels()).toEqual(["XVOISxvois", "How it works", "Find a seller", "Get a quote"]);
    expect((await screen.findByRole("link", { name: "Sign in" })).getAttribute("href")).toBe("/signin");
    expect(screen.getByRole("link", { name: "Make your agent" }).getAttribute("href")).toBe("/sites/new");
    expect(screen.queryByRole("link", { name: "Your agents" })).toBeNull();
  });

  it("leads a signed-in person back to the agents", async () => {
    fakeApi({ "GET /api/auth/session": signedIn });
    render(<SiteHeader hidden={LOCAL_TOOLS} />);
    expect((await screen.findByRole("link", { name: "Your agents" })).getAttribute("href")).toBe("/sites");
    expect(labels()).toEqual(["XVOISxvois", "How it works", "Find a seller", "Get a quote", "Your agents"]);
  });

  it("offers no second start to somebody who is making an agent or signing in", async () => {
    for (const pathname of ["/sites/new", "/signin", "/oauth/authorize"]) {
      fakeApi({ "GET /api/auth/session": signedOut });
      place.pathname = pathname;
      render(<SiteHeader hidden={LOCAL_TOOLS} />);
      await screen.findByRole("link", { name: "Sign in" });
      expect(screen.queryByRole("link", { name: "Make your agent" }), pathname).toBeNull();
      cleanup();
      resetFakes();
    }
  });

  it("keeps working when sign-in fails or is not set up", async () => {
    fakeApi({ "GET /api/auth/session": refusal(500, "ACTION_FAILED", "Broken.") });
    render(<SiteHeader hidden={LOCAL_TOOLS} />);
    expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
    cleanup();
    resetFakes();
    const { calls } = fakeApi({ "GET /api/auth/session": { recent: false, methods: { google: false, email: false } } });
    render(<SiteHeader hidden={LOCAL_TOOLS} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(labels()).toEqual(["XVOISxvois", "How it works", "Find a seller", "Get a quote"]);
  });
});

describe("the menu on a phone", () => {
  const open = () => document.getElementById("site-menu");

  it("holds every destination, keeps the page behind it still, and gives the focus back on Escape", async () => {
    fakeApi({ "GET /api/auth/session": signedIn });
    render(
      <div>
        <SiteHeader hidden={LOCAL_TOOLS} />
        <section data-testid="page">Page</section>
      </div>,
    );
    await screen.findByRole("link", { name: "Your agents" });
    const button = screen.getByRole("button", { name: "Open the menu" });
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const links = within(open() as HTMLElement).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["How it works", "Find a seller", "Get a quote", "Make your agent", "Your agents", "Account"]);
    expect(links[2]?.getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("page").hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(open()).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(screen.getByTestId("page").hasAttribute("inert")).toBe(false);
  });

  it("closes after a choice", async () => {
    fakeApi({ "GET /api/auth/session": signedOut });
    render(<SiteHeader hidden={LOCAL_TOOLS} />);
    await screen.findByRole("link", { name: "Sign in" });
    fireEvent.click(screen.getByRole("button", { name: "Open the menu" }));
    const link = within(open() as HTMLElement).getByRole("link", { name: "Make your agent" });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(open()).toBeNull();
  });
});
