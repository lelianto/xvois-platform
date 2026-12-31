// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BuyerSearchProvider, useBuyerSearch } from "@/components/buyer-search-context";
import { Vois } from "@/components/vois";

const navigation = vi.hoisted(() => ({ pathname: "/", push: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => navigation.pathname, useRouter: () => ({ push: navigation.push }) }));

function PendingQuestion() {
  return <output>{useBuyerSearch()?.handoff?.question}</output>;
}

afterEach(() => {
  cleanup();
  navigation.push.mockClear();
  navigation.pathname = "/";
  vi.unstubAllGlobals();
});

it("hands off the question in memory and navigates to search without putting it in the URL", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  render(<BuyerSearchProvider><Vois /><PendingQuestion /></BuyerSearchProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Open Vois" }));
  const submit = screen.getByRole("button", { name: "Send" });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByRole("textbox", { name: "Message Vois" }), { target: { value: " acmemail.example budget Rp150.000 " } });
  fireEvent.click(submit);
  expect(screen.getByRole("dialog", { name: "Vois" }).getAttribute("aria-modal")).toBe("true");
  expect(screen.getByText("Opening Vois…")).toBeTruthy();
  expect(screen.getAllByText("acmemail.example budget Rp150.000")).toHaveLength(2);
  expect(navigation.push.mock.calls).toEqual([["/vois"]]);
});

it("shows the search page without a second Vois launcher", () => {
  navigation.pathname = "/vois";
  render(<BuyerSearchProvider><Vois /></BuyerSearchProvider>);
  expect(screen.queryByRole("button", { name: "Open Vois" })).toBeNull();
});
