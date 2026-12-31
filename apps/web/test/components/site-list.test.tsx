// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Home } from "@/components/home";
import { SiteList } from "@/components/sites/site-list";
import { DOMAIN, fakeApi, refusal, site } from "./sites-fixture";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("leads a new owner to the first agent", async () => {
  fakeApi({ "GET /api/sites": { sites: [] } });
  render(<SiteList />);
  expect(screen.getByRole("status").textContent).toContain("Loading");
  expect((await screen.findByRole("link", { name: "Make your first agent" })).getAttribute("href")).toBe("/sites/new");
});

it("shows the state of each agent and what needs attention", async () => {
  fakeApi({
    "GET /api/sites": {
      sites: [site({ state: "live", notice: "2 prices changed on your website." }), site({ domain: "b.example", state: "unverified" })],
    },
  });
  render(<SiteList />);
  const first = await screen.findByRole("link", { name: new RegExp(DOMAIN) });
  expect(first.getAttribute("href")).toBe(`/sites/${DOMAIN}`);
  expect(first.textContent).toContain("Live");
  expect(first.textContent).toContain("2 prices changed on your website.");
  expect(screen.getByRole("link", { name: /b\.example/ }).textContent).toContain("Domain not proven");
  expect(screen.getByRole("link", { name: "Add a website" }).getAttribute("href")).toBe("/sites/new");
  expect(screen.getByRole("link", { name: "Your Seller Agents" }).getAttribute("aria-current")).toBe("page");
  // The page is about all agents, so it has no menu of one agent.
  expect(screen.queryByRole("navigation", { name: "This agent" })).toBeNull();
});

it("can try again after an error, and sends a signed-out person to sign in", async () => {
  fakeApi({ "GET /api/sites": [refusal(500, "ACTION_FAILED", "Something went wrong."), { sites: [] }] });
  render(<SiteList />);
  expect((await screen.findByRole("alert")).textContent).toContain("Something went wrong.");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No agents yet");

  cleanup();
  fakeApi({ "GET /api/sites": refusal(401, "UNAUTHENTICATED") });
  render(<SiteList />);
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/signin?next=%2Fsites"));
});

it("links to seller onboarding and makes search the buyer entry point on the home page", () => {
  fakeApi({ "GET /agent-manifest.json": refusal(404, "NOT_FOUND") });
  render(<Home deals={false} />);
  expect(screen.getByRole("link", { name: "Create a Seller Agent" }).getAttribute("href")).toBe("/sites/new");
  expect(screen.getByRole("link", { name: "Find sellers with Vois" }).getAttribute("href")).toBe("/vois");
});

it("shows the picture of each website, and a placeholder where there is none", async () => {
  fakeApi({ "GET /api/sites": { sites: [site({ domain: "a.example", name: "Atlas" }), site({ domain: "b.example", name: "Birch" })] } });
  const { container } = render(<SiteList />);
  await screen.findByRole("link", { name: /a\.example/ });
  const [first, second] = [...container.querySelectorAll("main img")] as [HTMLImageElement, HTMLImageElement];
  expect(first.src).toBe(new URL("/api/sites/a.example/picture", window.location.origin).href);
  expect(first.getAttribute("loading")).toBe("lazy");
  const show = (image: HTMLImageElement, naturalWidth: number, naturalHeight: number) => {
    Object.defineProperties(image, { naturalWidth: { value: naturalWidth }, naturalHeight: { value: naturalHeight } });
    fireEvent.load(image);
  };
  show(first, 1200, 630);
  await waitFor(() => expect(first.className).toContain("opacity-100"));
  expect(first.className).toContain("object-cover");
  // A square logo would lose its edges, so it is shown whole.
  show(second, 512, 512);
  await waitFor(() => expect(second.className).toContain("object-contain"));
  fireEvent.error(second);
  expect(container.querySelectorAll("main img")).toHaveLength(1);
  // The placeholder is only for the eye. The name is there in words.
  expect(screen.getByText("B").closest("[aria-hidden]")).not.toBeNull();
  expect(screen.getByRole("link", { name: /^b\.exampleBirch/ })).toBeDefined();
});
