// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LinkPreview } from "@/components/sites/link-preview";
import { SHARE_NOTE } from "@/lib/plain-language";

afterEach(cleanup);

const show = () => render(<LinkPreview page="https://xvois.com/agents/harbor.example" name="Harbor Hotel" />);
const address = () => screen.getByRole("img").getAttribute("src");
const still = () => new URL(address() ?? "", "https://xvois.com");

it("shows the picture that chats get, and moves only when the owner asks", () => {
  show();
  expect(still().pathname).toBe("/_next/image");
  expect(still().searchParams.get("url")).toBe("/agents/harbor.example/preview.png");
  expect(screen.getByRole("img").getAttribute("loading")).toBe("lazy");
  expect(screen.getByText(SHARE_NOTE)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Play the motion" }));
  expect(address()).toBe("/agents/harbor.example/preview.gif");
  fireEvent.click(screen.getByRole("button", { name: "Stop the motion" }));
  expect(still().searchParams.get("url")).toBe("/agents/harbor.example/preview.png");
});

it("says so when the picture cannot be loaded", () => {
  show();
  fireEvent.error(screen.getByRole("img"));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText(/cannot be shown right now/)).toBeTruthy();
});
