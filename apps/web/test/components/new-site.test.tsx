// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NewSite } from "@/components/sites/new-site";
import { DOMAIN, fakeApi, preview, refusal, site } from "./sites-fixture";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

beforeEach(() => {
  router.push.mockClear();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/sites/new");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function enter(address: string) {
  fireEvent.change(screen.getByLabelText("Website address"), { target: { value: address } });
  fireEvent.click(screen.getByRole("button", { name: "Show my agent" }));
}

it("explains a wrong address and keeps the focus on the field", () => {
  const api = fakeApi({});
  render(<NewSite />);
  enter("my shop");
  expect(screen.getByRole("alert").textContent).toContain("yourshop.com");
  expect(document.activeElement).toBe(screen.getByLabelText("Website address"));
  expect(api.calls).toEqual([]);
});

it("shows honest progress, then what was found, where it came from and what could not be read", async () => {
  let finish = (_value: object) => {};
  const api = fakeApi({ "POST /api/sites/previews": new Promise<object>((resolve) => (finish = resolve)) });
  render(<NewSite />);
  enter(DOMAIN);
  const progress = await screen.findByRole("heading", { name: `Reading ${DOMAIN}` });
  await waitFor(() => expect(document.activeElement).toBe(progress));
  expect(screen.getByText(/seconds so far/)).toBeTruthy();
  finish(preview());

  const heading = await screen.findByRole("heading", { name: "Harbor Hotel" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(api.sent("POST /api/sites/previews")).toEqual([{ url: `https://${DOMAIN}/` }]);
  expect(screen.getByText("USD 80.00 per night")).toBeTruthy();
  expect(screen.getByText(/Sea room from only \$80 a night/)).toBeTruthy();
  expect(screen.getByText("This is a PDF, not a page.")).toBeTruthy();
  expect(window.location.search).toBe("?preview=p1");
});

it("can be stopped while reading", async () => {
  fakeApi({ "POST /api/sites/previews": new Promise<object>(() => {}) });
  const passed = globalThis.fetch;
  vi.stubGlobal("fetch", (path: string, init: RequestInit) =>
    Promise.race([
      passed(path, init),
      new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("Stopped", "AbortError")))),
    ]),
  );
  render(<NewSite />);
  enter(DOMAIN);
  fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
  expect(await screen.findByLabelText("Website address")).toHaveProperty("value", DOMAIN);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("says why a website could not be read and keeps the address", async () => {
  fakeApi({ "POST /api/sites/previews": refusal(422, "BLOCKED_BY_ROBOTS") });
  render(<NewSite />);
  enter(DOMAIN);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("robots.txt");
  await waitFor(() => expect(document.activeElement).toBe(alert));
  expect(screen.getByLabelText("Website address")).toHaveProperty("value", DOMAIN);
});

it("says that a website refuses programs, and who can change that", async () => {
  fakeApi({ "POST /api/sites/previews": refusal(422, "BLOCKED_BY_WEBSITE") });
  render(<NewSite />);
  enter(DOMAIN);
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("XVOIS-Compiler");
  expect(alert.textContent).not.toContain("Check the address");
});

it("lets the owner start a manual draft after the site refuses reading", async () => {
  const api = fakeApi({
    "POST /api/sites/previews": [
      refusal(422, "BLOCKED_BY_ROBOTS"),
      preview({ name: DOMAIN, manual: true, pages: [], offers: [], skipped: [] }),
    ],
  });
  render(<NewSite />);
  enter(DOMAIN);
  fireEvent.click(await screen.findByRole("button", { name: "Start without reading" }));
  expect(await screen.findByRole("heading", { name: DOMAIN })).toBeTruthy();
  expect(screen.getByText(/write facts and prices yourself/)).toBeTruthy();
  expect(api.sent("POST /api/sites/previews")).toEqual([{ url: `https://${DOMAIN}/` }, { url: `https://${DOMAIN}/`, manual: true }]);
});

it("answers a question from the preview and shows text from the website as plain text", async () => {
  fakeApi({
    "GET /api/sites/previews/p1": preview(),
    "POST /api/sites/previews/p1/questions": {
      answered: true,
      text: "<img src=x onerror=alert(1)> USD 80",
      sources: ["https://harbor-hotel.example/rooms", "javascript:alert(1)"],
    },
  });
  render(<NewSite previewId="p1" />);
  fireEvent.change(await screen.findByLabelText("Your question"), { target: { value: "How much?" } });
  fireEvent.click(screen.getByRole("button", { name: "Ask" }));
  const answer = await screen.findByTestId("site-answer");
  expect(answer.textContent).toContain("<img src=x onerror=alert(1)> USD 80");
  expect(answer.querySelector("img")).toBeNull();
  expect([...answer.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual(["https://harbor-hotel.example/rooms"]);
  expect(answer.textContent).toContain("javascript:alert(1)");
});

it("goes to sign-in when needed, and continues with the same preview afterwards", async () => {
  const api = fakeApi({
    "GET /api/sites/previews/p1": preview(),
    "POST /api/sites": [refusal(401, "UNAUTHENTICATED"), site({ state: "unverified" })],
  });
  render(<NewSite previewId="p1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Make this agent yours" }));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/signin?next=${encodeURIComponent("/sites/new?preview=p1")}`));

  cleanup();
  render(<NewSite previewId="p1" />);
  await waitFor(() => expect(router.push).toHaveBeenLastCalledWith(`/sites/${DOMAIN}`));
  expect(api.sent("POST /api/sites")).toEqual([{ previewId: "p1" }, { previewId: "p1" }]);
});

it("saves nothing by itself when somebody only opens a preview link", async () => {
  const api = fakeApi({ "GET /api/sites/previews/p1": preview() });
  render(<NewSite previewId="p1" />);
  await screen.findByRole("button", { name: "Make this agent yours" });
  expect(api.calls.map((call) => call.route)).toEqual(["GET /api/sites/previews/p1"]);
});

it("does not go round in circles when signing in did not work", async () => {
  window.sessionStorage.setItem("xvois.site-to-create", "p1");
  fakeApi({ "GET /api/sites/previews/p1": preview(), "POST /api/sites": refusal(401, "UNAUTHENTICATED", "Sign in to continue.") });
  render(<NewSite previewId="p1" />);
  expect((await screen.findByRole("alert")).textContent).toContain("Sign in to continue.");
  expect(router.push).not.toHaveBeenCalled();
});

it("offers the form again when the preview is gone, and is clear about an empty website", async () => {
  fakeApi({ "GET /api/sites/previews/p1": refusal(404, "NOT_FOUND") });
  render(<NewSite previewId="p1" />);
  expect((await screen.findByRole("alert")).textContent).toContain("not kept any more");
  expect(screen.getByLabelText("Website address")).toBeTruthy();

  cleanup();
  fakeApi({ "GET /api/sites/previews/p2": preview({ id: "p2", pages: [], offers: [] }) });
  render(<NewSite previewId="p2" />);
  expect(await screen.findByText(/found no text on this website/)).toBeTruthy();
  expect(screen.queryByLabelText("Your question")).toBeNull();
});
