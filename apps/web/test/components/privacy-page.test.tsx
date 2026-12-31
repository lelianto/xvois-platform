// @vitest-environment jsdom
import { DEALS_KEPT_MS } from "@xvois/onboarding";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PrivacyPage } from "@/components/privacy-page";
import { FOOTER_NAV } from "@/lib/site-nav";

afterEach(cleanup);

describe("the privacy page", () => {
  it("names the time that deals are really kept", () => {
    render(<PrivacyPage deals />);
    expect(screen.getByRole("heading", { level: 2, name: "When you ask a seller for a price" })).toBeTruthy();
    expect(screen.getByText(new RegExp(`^${DEALS_KEPT_MS / 86_400_000} days after your request`))).toBeTruthy();
  });

  it("does not describe deals while they are switched off", () => {
    render(<PrivacyPage deals={false} />);
    expect(screen.queryByRole("heading", { name: "When you ask a seller for a price" })).toBeNull();
  });

  it("says what happens to purchases and where the AI provider is", () => {
    render(<PrivacyPage deals />);
    expect(screen.getByRole("heading", { level: 2, name: "When you authorize a purchase" })).toBeTruthy();
    expect(screen.getByText(/your account number is removed from it/)).toBeTruthy();
    expect(screen.getByText(/company in China/)).toBeTruthy();
  });

  it("is linked at the bottom of every page and says where to write", () => {
    expect(FOOTER_NAV.flatMap(({ items }) => items).map(({ href }) => href)).toContain("/privacy");
    render(<PrivacyPage deals />);
    expect(screen.getByRole("link", { name: "support@xvois.com" }).getAttribute("href")).toBe("mailto:support@xvois.com");
  });
});
