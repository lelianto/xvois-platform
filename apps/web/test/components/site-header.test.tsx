// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SiteHeader } from "@/components/site-header";
import { fakeApi, refusal, resetFakes, signedIn, signedOut } from "./fake-api";

const place = vi.hoisted(() => ({ pathname: "/agents" }));
vi.mock("next/navigation", () => ({ usePathname: () => place.pathname }));

const links = () => within(screen.getByRole("navigation", { name: "Primary" })).getAllByRole("link");
const labels = () => links().map((link) => link.textContent);

afterEach(() => {
  cleanup();
  resetFakes();
  place.pathname = "/agents";
});

it("shows the directory immediately and sign-in after checking the session", async () => {
  fakeApi({ "GET /api/auth/session": signedOut });
  render(<SiteHeader />);
  expect(labels()).toEqual(["Seller directory"]);
  expect(links()[0]?.getAttribute("aria-current")).toBe("page");
  expect((await screen.findByRole("link", { name: "Sign in" })).getAttribute("href")).toBe("/signin");
  expect(labels()).toEqual(["Seller directory", "Sign in"]);
});

it("links to the signed-in workspace instead of sign-in", async () => {
  fakeApi({ "GET /api/auth/session": signedIn });
  place.pathname = "/sites";
  render(<SiteHeader />);
  const workspace = await screen.findByRole("link", { name: "Your Seller Agents" });
  expect(workspace.getAttribute("href")).toBe("/sites");
  expect(workspace.getAttribute("aria-current")).toBe("page");
  expect(links()[0]?.getAttribute("aria-current")).toBeNull();
  expect(labels()).toEqual(["Seller directory", "Your Seller Agents"]);
});

it("keeps working when sign-in fails or is not set up", async () => {
  fakeApi({ "GET /api/auth/session": refusal(500, "ACTION_FAILED", "Broken.") });
  render(<SiteHeader />);
  expect(await screen.findByRole("link", { name: "Sign in" })).toBeTruthy();
  cleanup();
  resetFakes();
  const { calls } = fakeApi({ "GET /api/auth/session": { recent: false, methods: { google: false, email: false } } });
  render(<SiteHeader />);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(labels()).toEqual(["Seller directory"]);
});
