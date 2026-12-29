// @vitest-environment jsdom
import type { SiteDetails } from "@xvois/onboarding/contract";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentForm } from "@/components/sites/content-form";
import { NO_CHANGES } from "@/components/sites/content";
import { offer, site } from "./sites-fixture";

afterEach(cleanup);

const pack = offer({ title: "Mail pack", tax: "excluded", currency: "USD", approved: true, comparisonEligible: true });

function open(change: Partial<SiteDetails> = {}) {
  const onSave = vi.fn();
  render(
    <ContentForm
      part="prices"
      site={site({ offers: [pack], ...change })}
      changes={NO_CHANGES}
      busy={false}
      settingUp={false}
      preselect={false}
      onSave={onSave}
    />,
  );
  return { onSave, row: within(screen.getByRole("list", { name: "Prices" })) };
}

describe("the options of one price", () => {
  it("sit in one closed part, and its line says what is set", () => {
    const { row } = open({ offers: [{ ...pack, comparison: { emailsPerPack: 100_000, maxPacks: 2 } }] });
    const parts = row.getAllByRole("group").filter((part) => part.tagName === "DETAILS");
    expect(parts).toHaveLength(1);
    expect(parts[0]?.querySelector("summary")?.textContent).toBe("Tax and buy link for Mail pack: compared as 100,000 emails");
  });

  it("names the price in every label for a screen reader", () => {
    const { row } = open();
    for (const label of ["Tax rate for Mail pack (%)", "Buy link for Mail pack only (optional)", "Emails per pack for Mail pack"]) {
      expect(row.getByLabelText(label)).toBeTruthy();
    }
  });

  it("counts a change of the comparison as not saved, and saves it", () => {
    const { onSave, row } = open();
    expect(screen.queryByText("Not saved yet.")).toBeNull();
    fireEvent.change(row.getByLabelText("Emails per pack for Mail pack"), { target: { value: "1000" } });
    fireEvent.change(row.getByLabelText("Maximum packs per quote for Mail pack"), { target: { value: "2" } });
    expect(screen.getByText("Not saved yet.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave.mock.calls[0]?.[0].offers).toEqual([
      { id: pack.id, fingerprint: pack.fingerprint, comparison: { emailsPerPack: 1000, maxPacks: 2 } },
    ]);
  });

  it("takes a price out of the comparison when the field is emptied", () => {
    const { onSave, row } = open({ offers: [{ ...pack, comparison: { emailsPerPack: 1000, maxPacks: 2 } }] });
    fireEvent.change(row.getByLabelText("Emails per pack for Mail pack"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave.mock.calls[0]?.[0].offers[0].comparison).toBeNull();
  });
});
