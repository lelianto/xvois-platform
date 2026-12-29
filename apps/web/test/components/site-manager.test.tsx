// @vitest-environment jsdom
import type { SiteDetails } from "@xvois/onboarding/contract";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROOF_HELP } from "@/components/sites/proof-step";
import { SiteManager, type StepUp } from "@/components/sites/site-manager";
import { ownerDeal, ownerDeals } from "./deals-fixture";
import { DOMAIN, fakeApi, offer, page, refusal, site, unproven } from "./sites-fixture";

const router = { push: vi.fn(), replace: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const PATH = `/api/sites/${DOMAIN}`;
const approved = (change: Partial<SiteDetails> = {}) =>
  site({ pages: [page({ approved: true })], offers: [offer({ approved: true })], approvedUntil: "2027-12-24T08:00:00.000Z", ...change });
/** A website whose owner approved something before, so nothing is ticked for them. */
const again = (change: Partial<SiteDetails> = {}) => site({ approvedBefore: true, ...change });
const heading = (name: string) => screen.findByRole("heading", { name });
const button = (name: string) => screen.getByRole("button", { name });
const check = (name: RegExp) => screen.getByRole("checkbox", { name });

const none = { questions: 0, unanswered: 0, quotes: 0, linksGiven: 0, clicks: 0 };
const RESULTS = { days: 30, since: "2026-11-25T00:00:00.000Z", page: { ...none, questions: 3 }, agent: { ...none, questions: 4 } };

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  router.push.mockClear();
  router.replace.mockClear();
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("prove the domain", () => {
  it("shows one line first, and copies it", async () => {
    fakeApi({ [`GET ${PATH}`]: unproven() });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prove that the domain is yours");
    fireEvent.click(button("Copy: Your line"));
    await screen.findByText("Your line copied");
    expect(writeText).toHaveBeenCalledWith('<meta name="xvois-domain-verification" content="abc">');
    expect(screen.getByText(/plain text, not a script/)).toBeTruthy();
    expect(screen.getByText(/Use only what this page shows you/)).toBeTruthy();
  });

  describe("looks by itself", () => {
    const LOOK = `POST ${PATH}/look`;
    let hidden = false;
    const setHidden = (now: boolean) => {
      hidden = now;
      act(() => void document.dispatchEvent(new Event("visibilitychange")));
    };
    const pass = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1_000));
    /** The page has loaded before any time passes. */
    const open = async () => {
      render(<SiteManager domain={DOMAIN} />);
      await pass(0);
    };
    beforeEach(() => {
      hidden = false;
      vi.useFakeTimers();
      vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("goes on without a click when the line is there, and says nothing alarming before", async () => {
      const api = fakeApi({ [`GET ${PATH}`]: unproven(), [LOOK]: [{ problem: "TAG_NOT_FOUND" }, { site: site() }] });
      await open();
      await pass(3);
      expect(screen.getByText(/looks for your line by itself/)).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      await pass(16);
      expect(screen.getByRole("heading", { level: 1, name: "Check what your agent will say" })).toBeTruthy();
      expect(screen.getByText("Your domain is proven.")).toBeTruthy();
      await pass(120);
      expect(api.sent(LOOK)).toEqual([{ method: "html-meta" }, { method: "html-meta" }]);
    });

    it("explains a line in the wrong place without taking the focus", async () => {
      fakeApi({ [`GET ${PATH}`]: unproven(), [LOOK]: { problem: "TAG_OUTSIDE_HEAD" } });
      await open();
      await pass(3);
      expect(screen.getByText("The line is in the wrong place")).toBeTruthy();
      expect(document.activeElement).toBe(document.body);
    });

    it("rests while the page is hidden, and looks at once when the person comes back", async () => {
      const api = fakeApi({ [`GET ${PATH}`]: unproven(), [LOOK]: { problem: "TAG_NOT_FOUND" } });
      await open();
      await pass(3);
      setHidden(true);
      await pass(3_600);
      expect(api.sent(LOOK)).toHaveLength(1);
      setHidden(false);
      await pass(0);
      expect(api.sent(LOOK)).toHaveLength(2);
      for (let i = 0; i < 20; i += 1) {
        setHidden(true);
        setHidden(false);
      }
      await pass(1);
      expect(api.sent(LOOK)).toHaveLength(2);
    });

    it("ends after a while, stays below the limit of the server, and leaves the button", async () => {
      const api = fakeApi({ [`GET ${PATH}`]: unproven(), [LOOK]: { problem: "TAG_NOT_FOUND" } });
      await open();
      await pass(4 * 3_600);
      expect(api.sent(LOOK).length).toBeLessThan(60);
      expect(screen.getByText(/stopped looking by itself/)).toBeTruthy();
      expect(button("Check now")).toBeTruthy();
    });

    it.each([
      ["too many looks", 429, "RATE_LIMITED", false],
      ["another owner", 409, "CONFLICT", true],
      ["a session that ended", 401, "UNAUTHENTICATED", true],
    ])("stops after %s", async (_name, status, code, told) => {
      const api = fakeApi({ [`GET ${PATH}`]: unproven(), [LOOK]: refusal(status, code) });
      await open();
      await pass(300);
      expect(api.sent(LOOK)).toHaveLength(1);
      expect(screen.queryAllByRole("alert")).toHaveLength(told ? 1 : 0);
    });
  });

  it("shows the record with its short and full name, and copies the value", async () => {
    fakeApi({ [`GET ${PATH}`]: unproven() });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prove that the domain is yours");
    fireEvent.click(screen.getByLabelText("DNS record"));
    expect(screen.getByText("_xvois-challenge")).toBeTruthy();
    expect(screen.getByText(`_xvois-challenge.${DOMAIN}`)).toBeTruthy();
    fireEvent.click(button("Copy: Value"));
    await screen.findByText("Value copied");
    expect(writeText).toHaveBeenCalledWith("xvois-verification=abc");
    expect(screen.getByText(/DNS can take time/)).toBeTruthy();
  });

  it("checks the chosen way and moves the focus to the next step", async () => {
    const api = fakeApi({ [`GET ${PATH}`]: unproven(), [`POST ${PATH}/verify`]: site() });
    render(<SiteManager domain={DOMAIN} />);
    fireEvent.click(await screen.findByLabelText("File on the website"));
    expect(screen.getByText(`https://${DOMAIN}/.well-known/xvois-domain-verification.txt`)).toBeTruthy();
    fireEvent.click(button("Check now"));
    const next = await heading("Check what your agent will say");
    await waitFor(() => expect(document.activeElement).toBe(next));
    expect(api.sent(`POST ${PATH}/verify`)).toEqual([{ method: "well-known" }]);
  });

  it.each(Object.keys(PROOF_HELP).filter((code) => code !== "TOKEN_EXPIRED"))("explains %s and what to do", async (problem) => {
    fakeApi({
      [`GET ${PATH}`]: unproven(),
      [`POST ${PATH}/verify`]: refusal(422, "DOMAIN_VERIFICATION_FAILED", "Raw message.", problem),
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prove that the domain is yours");
    fireEvent.click(button("Check now"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(PROOF_HELP[problem]?.title);
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });

  it("shows the new value when the old one ran out", async () => {
    const fresh = unproven();
    fresh.claim = { ...fresh.claim, dns: { ...fresh.claim.dns, value: "xvois-verification=new" } };
    fakeApi({
      [`GET ${PATH}`]: [unproven(), fresh],
      [`POST ${PATH}/verify`]: refusal(422, "DOMAIN_VERIFICATION_FAILED", "Ran out.", "TOKEN_EXPIRED"),
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prove that the domain is yours");
    fireEvent.click(button("Check now"));
    expect((await screen.findByRole("alert")).textContent).toContain("The old value ran out");
    fireEvent.click(screen.getByLabelText("DNS record"));
    expect(screen.getByText("xvois-verification=new")).toBeTruthy();
  });

  it("uses the message of the server when another account has the domain", async () => {
    fakeApi({ [`GET ${PATH}`]: unproven(), [`POST ${PATH}/verify`]: refusal(409, "CONFLICT", "Another account manages it.") });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prove that the domain is yours");
    fireEvent.click(button("Check now"));
    expect((await screen.findByRole("alert")).textContent).toContain("Another account manages it.");
  });
});

describe("check the content", () => {
  it("lets the owner confirm the missing tax rate and fee with a selected price", async () => {
    const offers = [offer({
      tax: "excluded",
      currency: "USD",
      fees: [{ kind: "processing", label: "Processing fee", paidBy: "buyer", amountKnown: false }],
    })];
    const api = fakeApi({ [`GET ${PATH}`]: site({ offers }), [`PUT ${PATH}/content`]: approved() });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.change(screen.getByLabelText("Tax rate for Sea room (%)"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Processing fee for Sea room in USD"), { target: { value: "2.00" } });
    fireEvent.click(button("Approve and go live"));
    await waitFor(() => expect(api.sent(`PUT ${PATH}/content`)).toMatchObject([{
      statements: [
        { kind: "tax", offerId: "sea", included: false, ratePercent: 10 },
        { kind: "fee", offerId: "sea", feeKind: "processing", paidBy: "buyer", amount: 200 },
      ],
    }]));
  });

  it("shows the description that a tick approves, and says when buyers do not see it", async () => {
    const described = offer({ approved: true, description: "Two beds and a balcony", descriptionWaits: true });
    fakeApi({ [`GET ${PATH}`]: again({ offers: [described, offer({ id: "hill", title: "Hill room" })] }) });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(screen.getByText(/Two beds and a balcony/)).toBeTruthy();
    expect(screen.getAllByText("Buyers see this price without its description. Save to approve the description too.")).toHaveLength(1);
    expect(screen.getAllByText(/^Description:/)).toHaveLength(1);
  });

  it("shows the earlier description next to the new one", async () => {
    const old = offer({ approved: true, description: "Two beds" });
    const next = offer({ approved: true, description: "One bed", descriptionWaits: true, fingerprint: "offer-2" });
    fakeApi({ [`GET ${PATH}`]: again({ offers: [old] }), [`POST ${PATH}/refresh`]: again({ offers: [next] }) });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.click(button("Update now"));
    expect(await screen.findByText(/Before: .*The description was “Two beds”\./)).toBeTruthy();
  });

  it("asks for the monthly price when the website shows only the price for a year", async () => {
    fakeApi({ [`GET ${PATH}`]: site({ offers: [offer({ approvable: false, yearOnly: true, price: "price on request" })] }) });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(screen.getByText(/only for paying a year in advance.*Add your monthly price below/)).toBeTruthy();
    expect(screen.queryByText(/depends on something/)).toBeNull();
  });

  it("shows everything ticked the first time, and goes live with exactly that after one press", async () => {
    const offers = [offer({ tax: "included" }), offer({ id: "from", title: "Suite", price: "from USD 90.00", approvable: false })];
    const api = fakeApi({
      [`GET ${PATH}`]: site({ offers }),
      [`PUT ${PATH}/content`]: approved(),
      [`POST ${PATH}/publish`]: approved({ state: "live" }),
      [`GET ${PATH}/results`]: RESULTS,
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    // Everything that is approved can be read above the button.
    for (const text of [/USD 80\.00 per night/, /Twelve rooms by the sea/, /Guests can cancel/]) expect(screen.getByText(text)).toBeTruthy();
    expect(check(/Sea room/)).toHaveProperty("checked", true);
    expect(check(/Suite/)).toHaveProperty("checked", false);
    expect(screen.getByText(/Chosen: 2 of 2 pages, 1 of 2 prices/)).toBeTruthy();
    fireEvent.click(check(/Harbor Hotel/));
    fireEvent.click(button("Approve and go live"));
    await heading("Your agent is live");
    expect(api.sent(`PUT ${PATH}/content`)).toEqual([
      {
        pages: [{ url: `https://${DOMAIN}/rooms`, fingerprint: "page-2" }],
        offers: [{ id: "sea", fingerprint: "offer-1" }],
        statements: [],
      },
    ]);
    expect(api.sent(`POST ${PATH}/publish`)).toHaveLength(1);
  });

  it("never goes live with a price that changed after it was shown", async () => {
    const changed = site({ offers: [offer({ price: "USD 95.00 per night", fingerprint: "offer-2" })] });
    const api = fakeApi({ [`GET ${PATH}`]: [site(), changed], [`PUT ${PATH}/content`]: refusal(409, "CONFLICT", "The website changed.") });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.click(button("Approve and go live"));
    expect((await screen.findByRole("alert")).textContent).toContain("Your website changed");
    expect(check(/Sea room.*USD 95\.00.*Changed/)).toHaveProperty("checked", false);
    expect(api.sent(`POST ${PATH}/publish`)).toEqual([]);
  });

  it("keeps the approval when going live is refused, and says why", async () => {
    fakeApi({
      [`GET ${PATH}`]: site(),
      [`PUT ${PATH}/content`]: approved(),
      [`POST ${PATH}/publish`]: refusal(403, "FORBIDDEN", "XVOIS checks this name first, so it cannot go live yet."),
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.click(button("Approve and go live"));
    await heading("Try it, then put it live");
    expect(screen.getByRole("alert").textContent).toContain("XVOIS checks this name first");
    expect(screen.getByText(/saved, but your agent is not live yet/)).toBeTruthy();
  });

  it("ticks nothing for an owner who approved before, and saves exactly what was chosen", async () => {
    const api = fakeApi({ [`GET ${PATH}`]: again(), [`PUT ${PATH}/content`]: approved() });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(screen.getAllByRole("checkbox").filter((box) => (box as HTMLInputElement).checked)).toEqual([]);
    fireEvent.click(button("Save and try it first"));
    expect(screen.getByRole("alert").textContent).toContain("Tick at least one");

    fireEvent.click(check(/Sea room/));
    fireEvent.click(screen.getByLabelText("Tax is included"));
    fireEvent.click(check(/Rooms/));
    fireEvent.change(screen.getByLabelText("A fact"), { target: { value: "Open on Sundays." } });
    fireEvent.click(button("Add fact"));
    fireEvent.change(screen.getByLabelText("A price for"), { target: { value: "Breakfast" } });
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "12.50" } });
    fireEvent.change(screen.getByLabelText("Currency"), { target: { value: "usd" } });
    fireEvent.click(screen.getByLabelText("One time"));
    expect(screen.getByText("The agent will say: Breakfast: USD 12.50 one time")).toBeTruthy();
    fireEvent.click(button("Add price"));
    fireEvent.click(button("Save and try it first"));

    await heading("Try it, then put it live");
    expect(api.sent(`PUT ${PATH}/content`)).toEqual([
      {
        pages: [{ url: `https://${DOMAIN}/rooms`, fingerprint: "page-2" }],
        offers: [{ id: "sea", fingerprint: "offer-1" }],
        statements: [
          { kind: "tax", offerId: "sea", included: true },
          { kind: "fact", text: "Open on Sundays." },
          { kind: "price", title: "Breakfast", amount: 1250, currency: "USD", period: "once" },
        ],
      },
    ]);
  });

  it("keeps the addresses to buy when the owner saves again", async () => {
    const links = [
      { kind: "link" as const, to: "https://pay.example/" },
      { kind: "link" as const, to: "https://pay.example/sea", offerId: "sea" },
    ];
    const api = fakeApi({ [`GET ${PATH}`]: again({ statements: links }), [`PUT ${PATH}/content`]: approved() });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(screen.getByLabelText("Buy link for all prices")).toHaveProperty("value", "https://pay.example/");
    fireEvent.click(check(/Rooms/));
    fireEvent.click(button("Save and try it first"));
    await heading("Try it, then put it live");
    expect(api.sent(`PUT ${PATH}/content`)).toMatchObject([{ statements: links }]);
  });

  it("saves an address to buy for all prices and for one, and removes an emptied one", async () => {
    const start = again({ statements: [{ kind: "link", to: "https://old.example/" }] });
    const api = fakeApi({ [`GET ${PATH}`]: start, [`PUT ${PATH}/content`]: approved() });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(screen.queryByLabelText(/Buy link for Sea room/)).toBeNull();
    fireEvent.click(check(/Sea room/));
    const one = screen.getByLabelText("Buy link for Sea room only (optional)");
    const all = screen.getByLabelText("Buy link for all prices");
    fireEvent.change(one, { target: { value: "http://pay.example/sea" } });
    fireEvent.change(all, { target: { value: "0812 3456 7890" } });
    fireEvent.click(button("Save and try it first"));
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(document.activeElement).toBe(one);
    expect(api.sent(`PUT ${PATH}/content`)).toEqual([]);

    fireEvent.change(one, { target: { value: " https://pay.example/sea " } });
    fireEvent.change(all, { target: { value: "" } });
    fireEvent.click(button("Save and try it first"));
    await heading("Try it, then put it live");
    expect(api.sent(`PUT ${PATH}/content`)).toMatchObject([
      { statements: [{ kind: "link", to: "https://pay.example/sea", offerId: "sea" }] },
    ]);
  });

  describe("an address to buy that is already on the website", () => {
    const own = { to: "https://harbor-hotel.example/book", label: "Book now", sourceUrl: "https://harbor-hotel.example/" };
    const other = { to: "https://pay.example/harbor", label: "Pay", sourceUrl: "https://harbor-hotel.example/rooms", elsewhere: true as const };
    const field = () => screen.getByLabelText("Buy link for all prices");

    it("is filled in the first time, says where it comes from, and is approved with the rest", async () => {
      const api = fakeApi({ [`GET ${PATH}`]: site({ foundLinks: [own, other] }), [`PUT ${PATH}/content`]: approved() });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Check what your agent will say");
      expect(field()).toHaveProperty("value", own.to);
      expect(screen.getByText(/XVOIS filled this in from “Book now” on your website/)).toBeTruthy();
      fireEvent.click(button("Save and try it first"));
      await heading("Try it, then put it live");
      expect(api.sent(`PUT ${PATH}/content`)).toMatchObject([{ statements: [{ kind: "link", to: own.to }] }]);
    });

    it("stays away when the owner empties the field", async () => {
      const api = fakeApi({ [`GET ${PATH}`]: site({ foundLinks: [own] }), [`PUT ${PATH}/content`]: approved() });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Check what your agent will say");
      fireEvent.change(field(), { target: { value: "" } });
      expect(screen.queryByText(/XVOIS filled this in/)).toBeNull();
      fireEvent.click(button("Save and try it first"));
      await heading("Try it, then put it live");
      expect(api.sent(`PUT ${PATH}/content`)).toMatchObject([{ statements: [] }]);
    });

    it("is only offered when it leads to another website", async () => {
      fakeApi({ [`GET ${PATH}`]: site({ foundLinks: [other] }) });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Check what your agent will say");
      expect(field()).toHaveProperty("value", "");
      fireEvent.click(button("Use https://pay.example/harbor"));
      expect(field()).toHaveProperty("value", other.to);
      expect(document.activeElement).toBe(field());
    });

    it("is only offered later, and never replaces what the owner saved", async () => {
      fakeApi({ [`GET ${PATH}`]: again({ foundLinks: [own], statements: [{ kind: "link", to: "https://old.example/" }] }) });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Check what your agent will say");
      expect(field()).toHaveProperty("value", "https://old.example/");
      expect(button(`Use ${own.to}`)).toBeTruthy();
    });
  });

  it("does not lose something that was typed but not added", async () => {
    const api = fakeApi({ [`GET ${PATH}`]: again() });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.click(check(/Rooms/));
    fireEvent.change(screen.getByLabelText("A fact"), { target: { value: "Open on Sundays." } });
    fireEvent.click(button("Save and try it first"));
    expect(document.activeElement).toBe(screen.getByLabelText("A fact"));
    expect(api.sent(`PUT ${PATH}/content`)).toEqual([]);
  });

  it("does not offer to approve a price that depends on something", async () => {
    fakeApi({ [`GET ${PATH}`]: again({ offers: [offer({ approvable: false, price: "from USD 80.00" })] }) });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(check(/Sea room/)).toHaveProperty("disabled", true);
    expect(screen.getByText(/cannot be approved as one number/)).toBeTruthy();
  });

  it("shows what changed after a conflict and keeps the other choices", async () => {
    const changed = again({ offers: [offer({ price: "USD 95.00 per night", fingerprint: "offer-2" })] });
    const api = fakeApi({
      [`GET ${PATH}`]: [again(), changed],
      [`PUT ${PATH}/content`]: [refusal(409, "CONFLICT", "The website changed."), approved()],
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.click(check(/Sea room/));
    fireEvent.click(check(/Rooms/));
    fireEvent.change(screen.getByLabelText("A fact"), { target: { value: "Open on Sundays." } });
    fireEvent.click(button("Add fact"));
    fireEvent.click(button("Save and try it first"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Your website changed");
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(check(/Sea room.*USD 95\.00.*Changed/)).toHaveProperty("checked", false);
    expect(screen.getByText(/You chose this before it changed.*Before: USD 80\.00 per night/)).toBeTruthy();
    expect(check(/Rooms/)).toHaveProperty("checked", true);
    expect(screen.getByText("Open on Sundays.")).toBeTruthy();

    fireEvent.click(check(/Sea room/));
    fireEvent.click(button("Save and try it first"));
    await heading("Try it, then put it live");
    expect(api.sent(`PUT ${PATH}/content`)[1]).toMatchObject({ offers: [{ id: "sea", fingerprint: "offer-2" }] });
  });

  it("keeps the choices when the session ended, and signs in in another tab", async () => {
    fakeApi({ [`GET ${PATH}`]: again(), [`PUT ${PATH}/content`]: refusal(401, "UNAUTHENTICATED") });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    fireEvent.click(check(/Rooms/));
    fireEvent.click(button("Save and try it first"));
    const link = await screen.findByRole("link", { name: /Sign in again/ });
    expect(link.getAttribute("target")).toBe("_blank");
    expect(check(/Rooms/)).toHaveProperty("checked", true);
  });
});

describe("try it and put it live", () => {
  it("asks, then makes going live the main step", async () => {
    const api = fakeApi({
      [`GET ${PATH}`]: approved(),
      [`POST ${PATH}/questions`]: { answered: true, text: "USD 80", sources: [] },
      [`POST ${PATH}/publish`]: approved({ state: "live" }),
      [`GET ${PATH}/results`]: RESULTS,
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Try it, then put it live");
    fireEvent.change(screen.getByLabelText("Your question"), { target: { value: "How much?" } });
    fireEvent.click(button("Ask"));
    await screen.findByText("USD 80");
    expect(screen.getByRole("list", { name: "Steps" }).querySelector("[aria-current=step]")?.textContent).toContain("go live");
    fireEvent.click(button("Put it live"));
    const live = await heading("Your agent is live");
    await waitFor(() => expect(document.activeElement).toBe(live));
    expect(api.sent(`POST ${PATH}/questions`)).toEqual([{ question: "How much?" }]);
  });

  it("explains a proof that is gone when going live", async () => {
    fakeApi({
      [`GET ${PATH}`]: [approved(), approved({ ownership: { status: "missing", method: "dns-txt", verifiedAt: "2026-12-24T08:00:00.000Z" } })],
      [`POST ${PATH}/publish`]: refusal(422, "DOMAIN_VERIFICATION_FAILED", "Gone.", "NOT_VERIFIED"),
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Try it, then put it live");
    fireEvent.click(button("Put it live"));
    expect((await screen.findByRole("alert")).textContent).toContain("The proof of your domain is missing");
    await heading("Prove your domain again");
    expect(screen.getByText("xvois-verification=abc")).toBeTruthy();
  });

  it("goes back to the content when no approval holds any more, even when statements are left", async () => {
    fakeApi({ [`GET ${PATH}`]: site({ statements: [{ kind: "fact", text: "Open on Sundays." }] }) });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Check what your agent will say");
    expect(screen.getByText("Open on Sundays.")).toBeTruthy();
  });
});

/** Opens a menu of the running agent. */
const menu = (name: string | RegExp) => fireEvent.click(within(screen.getByRole("complementary")).getByRole("link", { name }));

describe("a running agent", () => {
  it("has a menu, shows its addresses, and can be paused and put live again", async () => {
    fakeApi({
      [`GET ${PATH}`]: approved({ state: "live" }),
      [`GET ${PATH}/results`]: RESULTS,
      [`POST ${PATH}/pause`]: approved({ state: "paused" }),
      [`POST ${PATH}/publish`]: approved({ state: "live" }),
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    const pageLinks = screen.getAllByRole("link", { name: "Open the agent's page" });
    expect(pageLinks.map((link) => link.getAttribute("href"))).toEqual([site().links.page, site().links.page]);
    menu("Share");
    const share = await heading("Share");
    await waitFor(() => expect(document.activeElement).toBe(share));
    expect(window.location.search).toBe("?tab=share");
    for (const address of Object.values(site().links)) expect(screen.getByText(address)).toBeTruthy();
    menu("Settings");
    fireEvent.click(button("Pause the agent"));
    await screen.findByText("Your agent is paused. It answers nobody.");
    menu("Overview");
    await heading("Your agent is paused");
    fireEvent.click(button("Put it live again"));
    const live = await heading("Your agent is live");
    await waitFor(() => expect(document.activeElement).toBe(live));
  });

  it("names the open menu in the browser tab", async () => {
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live" }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    expect(document.title).toBe(`Overview, ${DOMAIN} | XVOIS`);
    menu("Prices");
    expect(document.title).toBe(`Prices, ${DOMAIN} | XVOIS`);
  });

  it("says on the first menu what is missing, and leads to the place for it", async () => {
    fakeApi({
      [`GET ${PATH}`]: approved({ state: "live" }),
      [`GET ${PATH}/results`]: { ...RESULTS, page: none, agent: none },
      [`GET ${PATH}/deals`]: ownerDeals(),
    });
    render(<SiteManager domain={DOMAIN} deals />);
    await heading("What is still missing");
    const main = within(screen.getByRole("main"));
    expect(main.queryByRole("link", { name: /Add a price/ })).toBeNull();
    expect(await main.findByRole("link", { name: /Set the rules for deals/ })).toBeTruthy();
    expect((await main.findByRole("link", { name: "Share your agent" })).getAttribute("href")).toBe(`/sites/${DOMAIN}?tab=share`);
    expect(main.getByRole("link", { name: /^Prices 1 of 1 price from your website, 0 added by you/ })).toBeTruthy();
    fireEvent.click(main.getByRole("link", { name: /Say where people can buy/ }));
    await heading("Prices");
    expect(window.location.search).toBe("?tab=prices");
  });

  it("says nothing is missing when nothing is, and shows all numbers", async () => {
    const complete = approved({ state: "live", statements: [{ kind: "link", to: "https://pay.example/" }] });
    fakeApi({ [`GET ${PATH}`]: complete, [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    fireEvent.click(await screen.findByRole("link", { name: "See all numbers" }));
    await heading("Results");
    menu("Overview");
    await heading("Your agent is live");
    expect(screen.queryByRole("heading", { name: "What is still missing" })).toBeNull();
  });

  it("puts what waits first: its button is the main one, and a buyer who waits is named", async () => {
    const asked = ownerDeal({ status: "asked", target: { amount: 8_000, currency: "USD" } });
    fakeApi({
      [`GET ${PATH}`]: approved({ state: "live", toCheck: { prices: 0, pages: 2 } }),
      [`GET ${PATH}/results`]: RESULTS,
      [`GET ${PATH}/deals`]: ownerDeals({ deals: [asked] }),
    });
    render(<SiteManager domain={DOMAIN} deals />);
    await screen.findByText("1 buyer waits for a price from you.");
    const main = within(screen.getByRole("main"));
    expect(main.queryByRole("link", { name: "Open the agent's page" })).toBeNull();
    expect(main.getByText("2 pages wait for your approval.")).toBeTruthy();
    fireEvent.click(main.getByRole("link", { name: "See the requests" }));
    await heading("Deals");
    expect(button("Offer this price")).toBeTruthy();
  });

  it("keeps the save button in view while something is not saved, and only then", async () => {
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live" }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    menu("Prices");
    const bar = () => document.querySelector("[data-bar]");
    expect(bar()).toBeNull();
    fireEvent.click(check(/Sea room/));
    expect(within(bar() as HTMLElement).getByRole("button", { name: "Save" })).toBeTruthy();
    expect(screen.getByText("Not saved yet.")).toBeTruthy();
    fireEvent.click(check(/Sea room/));
    expect(bar()).toBeNull();
    fireEvent.change(screen.getByLabelText("Buy link for all prices"), { target: { value: "https://pay.example/" } });
    expect(bar()).toBeTruthy();
    fireEvent.click(button("Undo changes"));
    expect(bar()).toBeNull();
    expect(screen.queryByText("Not saved yet.")).toBeNull();
  });

  it("has its menu in place before the agent is loaded, and when it cannot be loaded", async () => {
    fakeApi({ [`GET ${PATH}`]: refusal(500, "ACTION_FAILED", "Broken.") });
    render(<SiteManager domain="other.example" />);
    expect(screen.getByRole("status").textContent).toContain("Loading your agent");
    expect(within(screen.getByRole("navigation", { name: "This agent" })).getByRole("link", { name: "Prices" })).toBeTruthy();
    cleanup();
    render(<SiteManager domain={DOMAIN} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Broken.");
    expect(screen.getByRole("navigation", { name: "This agent" })).toBeTruthy();
    expect(button("Try again")).toBeTruthy();
  });

  it("opens the menu of the address, and goes back with the browser", async () => {
    window.history.replaceState(null, "", "?tab=results");
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live" }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Results");
    await screen.findByRole("row", { name: "Questions 3 4" });
    act(() => {
      window.history.replaceState(null, "", "?tab=settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await heading("Settings");
  });

  it("folds the menu, remembers it, and still shows what waits", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
    Object.defineProperty(window, "localStorage", { configurable: true, value: globalThis.localStorage });
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live", toCheck: { prices: 3, pages: 0 } }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    fireEvent.click(button("Collapse the menu"));
    menu("Prices, 3 to check");
    await heading("Prices");
    cleanup();
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prices");
    expect(button("Expand the menu").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button("Expand the menu"));
    expect(button("Collapse the menu")).toBeTruthy();
  });

  it("opens the menu from the button on a phone, and closes it after a choice or Escape", async () => {
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live" }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    const opener = button(`${DOMAIN} Overview, open the menu`);
    fireEvent.click(opener);
    expect(document.querySelector("main")?.hasAttribute("inert")).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.getElementById("app-menu")).toBeNull();
    expect(document.activeElement).toBe(opener);
    fireEvent.click(opener);
    const open = document.getElementById("app-menu") as HTMLElement;
    fireEvent.click(within(open).getByRole("link", { name: "Prices" }));
    await heading("Prices");
    expect(document.getElementById("app-menu")).toBeNull();
    expect(document.querySelector("main")?.hasAttribute("inert")).toBe(false);
  });

  it("lists the other websites and says which one needs the owner", async () => {
    const other = { domain: "bikes.example", host: "bikes.example", name: "Bikes", state: "live", notice: "Look.", updatedAt: "" };
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live" }), [`GET ${PATH}/results`]: RESULTS, "GET /api/sites": { sites: [other] } });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    fireEvent.click(screen.getByRole("button", { name: /change the website/ }));
    expect((await screen.findByRole("link", { name: /bikes\.example.*needs you/ })).getAttribute("href")).toBe("/sites/bikes.example");
    expect(screen.getByRole("link", { name: "Add a website" }).getAttribute("href")).toBe("/sites/new");
  });

  it("saves prices apart from pages and facts, and keeps what was typed in the other menu", async () => {
    const statements: SiteDetails["statements"] = [
      { kind: "fact", text: "Open on Sundays." },
      { kind: "link", to: "https://pay.example/" },
    ];
    const now = approved({ state: "live", statements });
    const api = fakeApi({ [`GET ${PATH}`]: now, [`GET ${PATH}/results`]: RESULTS, [`PUT ${PATH}/content`]: now });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    menu("Pages & facts");
    expect(screen.queryByLabelText("Buy link for all prices")?.closest("[hidden]")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("A fact"), { target: { value: "Dogs are welcome." } });
    menu("Prices");
    fireEvent.click(button("Save"));
    await screen.findByText("Your choices are saved.");
    menu("Pages & facts");
    expect(screen.getByLabelText("A fact")).toHaveProperty("value", "Dogs are welcome.");
    fireEvent.click(button("Add fact"));
    fireEvent.click(button("Save"));
    await screen.findByText("Your choices are saved.");
    expect(api.sent(`PUT ${PATH}/content`)).toEqual([
      { part: "prices", pages: [], offers: [{ id: "sea", fingerprint: "offer-1" }], statements: [statements[1]] },
      {
        part: "pages",
        pages: [{ url: `https://${DOMAIN}/`, fingerprint: "page-1" }],
        offers: [],
        statements: [statements[0], { kind: "fact", text: "Dogs are welcome." }],
      },
    ]);
  });

  it("undoes changes that are not saved", async () => {
    fakeApi({ [`GET ${PATH}`]: approved({ state: "live" }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    menu("Prices");
    fireEvent.click(check(/Sea room/));
    fireEvent.click(button("Undo changes"));
    expect(check(/Sea room/)).toHaveProperty("checked", true);
  });

  it("reads the website again and leads to what changed", async () => {
    const lost = approved({ state: "live", offers: [offer({ price: "USD 95.00 per night", fingerprint: "offer-2" })] });
    fakeApi({
      [`GET ${PATH}`]: approved({ state: "live" }),
      [`GET ${PATH}/results`]: RESULTS,
      [`POST ${PATH}/refresh`]: [approved({ state: "live" }), lost],
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Your agent is live");
    menu("Settings");
    fireEvent.click(button("Update now"));
    await screen.findByText(/Nothing changed/);
    fireEvent.click(button("Update now"));
    await heading("Prices");
    expect(screen.getByText(/Check the marked items in Prices\./)).toBeTruthy();
    expect(check(/Sea room.*Changed/)).toHaveProperty("checked", false);
    menu("Pages & facts");
    expect(check(/Harbor Hotel/)).toHaveProperty("checked", true);
  });

  describe("the website data", () => {
    const auto = () => screen.getByRole("switch", { name: "Automatic updates" });
    const live = approved({ state: "live" });
    const manual = approved({ state: "live", automaticUpdates: false });

    it("has one button for automatic updates on the first menu, and keeps what the server saved", async () => {
      const { sent } = fakeApi({
        [`GET ${PATH}`]: live,
        [`GET ${PATH}/results`]: RESULTS,
        [`PUT ${PATH}/updates`]: [manual, live],
      });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Website data");
      expect(auto().getAttribute("aria-checked")).toBe("true");
      expect(screen.getByText("Last updated on 24 December 2026.")).toBeTruthy();
      expect(screen.getByText(/reads your website once a day/)).toBeTruthy();
      fireEvent.click(auto());
      await screen.findByText("Automatic updates are off.");
      expect(auto().getAttribute("aria-checked")).toBe("false");
      expect(screen.getByText(/7 days without an update/)).toBeTruthy();
      menu("Settings");
      expect(auto().getAttribute("aria-checked")).toBe("false");
      fireEvent.click(auto());
      await screen.findByText("Automatic updates are on.");
      expect(sent(`PUT ${PATH}/updates`)).toEqual([{ automatic: false }, { automatic: true }]);
    });

    it("stays as it was when the server refuses, and says so next to the button", async () => {
      fakeApi({
        [`GET ${PATH}`]: live,
        [`GET ${PATH}/results`]: RESULTS,
        [`PUT ${PATH}/updates`]: refusal(500, "ACTION_FAILED", "Something went wrong. Try again later."),
      });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Website data");
      fireEvent.click(auto());
      const block = within(auto().closest("section") as HTMLElement);
      await block.findByText(/Something went wrong/);
      expect(auto().getAttribute("aria-checked")).toBe("true");
    });

    it("is updated by hand from the first menu, once at a time", async () => {
      let finish: (value: object) => void = () => undefined;
      const { sent } = fakeApi({
        [`GET ${PATH}`]: manual,
        [`GET ${PATH}/results`]: RESULTS,
        [`POST ${PATH}/refresh`]: new Promise<object>((done) => {
          finish = done;
        }),
      });
      render(<SiteManager domain={DOMAIN} />);
      await heading("Website data");
      fireEvent.click(button("Update now"));
      const busy = await screen.findByRole("button", { name: "Updating" });
      fireEvent.click(busy);
      fireEvent.click(auto());
      finish({ ...manual, readAt: "2026-12-28T08:00:00.000Z" });
      await screen.findByText(/Nothing changed/);
      expect(screen.getByText("Last updated on 28 December 2026.")).toBeTruthy();
      expect(sent(`POST ${PATH}/refresh`)).toHaveLength(1);
      expect(sent(`PUT ${PATH}/updates`)).toHaveLength(0);
    });

    it("uses no control of the browser that XVOIS cannot style", async () => {
      fakeApi({ [`GET ${PATH}`]: live, [`GET ${PATH}/results`]: RESULTS });
      const { container } = render(<SiteManager domain={DOMAIN} />);
      await heading("Website data");
      expect(container.querySelector("select, datalist")).toBeNull();
      expect(auto().tagName).toBe("BUTTON");
    });
  });

  it("shows what to put back while the proof is missing, and checks it", async () => {
    const ownership = { status: "missing", method: "dns-txt", verifiedAt: "2026-12-24T08:00:00.000Z" } as const;
    fakeApi({
      [`GET ${PATH}`]: approved({ state: "live", ownership }),
      [`GET ${PATH}/results`]: RESULTS,
      [`POST ${PATH}/verify`]: approved({ state: "live" }),
    });
    render(<SiteManager domain={DOMAIN} />);
    await heading("The proof of your domain is gone");
    fireEvent.click(button("Check now"));
    await screen.findByText("Your domain is proven.");
    expect(screen.queryByText("The proof of your domain is gone")).toBeNull();
  });

  it("tells apart a lapsed proof and a stop by XVOIS", async () => {
    const ownership = { status: "lapsed", method: "well-known", verifiedAt: "2026-12-24T08:00:00.000Z" } as const;
    fakeApi({ [`GET ${PATH}`]: approved({ state: "held", ownership }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("Prove your domain again");
    expect(screen.getByLabelText("File on the website")).toHaveProperty("checked", true);

    cleanup();
    fakeApi({ [`GET ${PATH}`]: approved({ state: "held", notice: "XVOIS is checking this name." }), [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    await heading("XVOIS stopped this agent");
    expect(screen.getByText("XVOIS is checking this name.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /live/ })).toBeNull();
  });
});

describe("remove", () => {
  async function askToRemove(stepUp?: StepUp) {
    render(<SiteManager domain={DOMAIN} stepUp={stepUp} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove this website" }));
    const dialog = screen.getByRole("dialog", { hidden: true });
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove", hidden: true }));
    return dialog;
  }

  it("asks first, confirms who it is, and tries once more", async () => {
    const api = fakeApi({ [`GET ${PATH}`]: approved(), [`DELETE ${PATH}`]: [refusal(403, "STEP_UP_REQUIRED"), { removed: true }] });
    const stepUp: StepUp = async (action) => {
      await expect(action()).rejects.toMatchObject({ code: "STEP_UP_REQUIRED" });
      return { done: true, value: await action() };
    };
    await askToRemove(stepUp);
    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/sites"));
    expect(api.sent(`DELETE ${PATH}`)).toHaveLength(2);
  });

  it("removes nothing when the person does not confirm", async () => {
    const api = fakeApi({ [`GET ${PATH}`]: approved(), [`DELETE ${PATH}`]: refusal(403, "STEP_UP_REQUIRED") });
    const dialog = await askToRemove(async (action) => {
      await action().catch(() => {});
      return { done: false };
    });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Remove", hidden: true })).toBeTruthy());
    expect(api.sent(`DELETE ${PATH}`)).toHaveLength(1);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("asks to sign in again when no other way is connected", async () => {
    fakeApi({ [`GET ${PATH}`]: approved(), [`DELETE ${PATH}`]: refusal(403, "STEP_UP_REQUIRED") });
    const dialog = await askToRemove();
    const link = await within(dialog).findByRole("link", { name: "Sign in again", hidden: true });
    expect(link.getAttribute("href")).toBe(`/signin?next=${encodeURIComponent(`/sites/${DOMAIN}`)}`);
  });
});

it("handles an unknown site, a failed load and a signed-out person", async () => {
  fakeApi({ [`GET ${PATH}`]: refusal(404, "NOT_FOUND") });
  render(<SiteManager domain={DOMAIN} />);
  await screen.findByRole("heading", { name: "No agent here" });

  cleanup();
  fakeApi({ [`GET ${PATH}`]: [refusal(500, "ACTION_FAILED"), site()] });
  render(<SiteManager domain={DOMAIN} />);
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await heading("Check what your agent will say");

  cleanup();
  fakeApi({ [`GET ${PATH}`]: refusal(401, "UNAUTHENTICATED") });
  render(<SiteManager domain={DOMAIN} />);
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/signin?next=${encodeURIComponent(`/sites/${DOMAIN}`)}`));
});

describe("the button in the notice", () => {
  const notice = "Buyers do not see the description of 1 price. Check the text and save.";
  const waits = () =>
    approved({
      state: "live",
      notice,
      noticeAction: "prices",
      toCheck: { prices: 1, pages: 0 },
      offers: [
        offer({ approved: true }),
        offer({ id: "hill", title: "Hill room", fingerprint: "offer-2", description: "Two beds", approved: true, descriptionWaits: true }),
      ],
    });
  const scroll = vi.fn();
  beforeEach(() => {
    scroll.mockClear();
    HTMLElement.prototype.scrollIntoView = scroll;
  });

  it("goes to the price that waits, marks it and the save button, and is gone after saving", async () => {
    const api = fakeApi({ [`GET ${PATH}`]: waits(), [`GET ${PATH}/results`]: RESULTS, [`PUT ${PATH}/content`]: approved({ state: "live" }) });
    render(<SiteManager domain={DOMAIN} />);
    fireEvent.click(await screen.findByRole("button", { name: "Check and approve" }));
    expect(document.activeElement).toBe(check(/Hill room/));
    expect(scroll.mock.instances).toEqual([check(/Hill room/).closest("li")]);
    expect(document.querySelectorAll("[data-highlight]")).toHaveLength(1);
    expect(button("Save").className).toContain("ring-copper");
    expect(screen.queryByRole("button", { name: "Check and approve" })).toBeNull();
    fireEvent.click(button("Save"));
    await screen.findByText("Your choices are saved.");
    expect(api.sent(`PUT ${PATH}/content`)).toHaveLength(1);
    expect(document.activeElement).toBe(await heading("Prices"));
    expect(button("Save").className).not.toContain("ring-copper");
    expect(document.querySelector("[data-highlight]")).toBeNull();
    menu("Overview");
    expect(screen.queryByText(notice)).toBeNull();
  });

  it("marks a changed price that has to be ticked, and not only the save button", async () => {
    const changed = approved({ state: "live", notice, noticeAction: "prices", toCheck: { prices: 1, pages: 0 }, offers: [offer()] });
    fakeApi({ [`GET ${PATH}`]: changed, [`GET ${PATH}/results`]: RESULTS });
    render(<SiteManager domain={DOMAIN} />);
    fireEvent.click(await screen.findByRole("button", { name: "Check and approve" }));
    expect(document.activeElement).toBe(check(/Sea room/));
    expect(check(/Sea room/).closest("[data-highlight]")).toBeTruthy();
    fireEvent.click(check(/Sea room/));
    expect(screen.queryByText(/Tick it if it is right/)).toBeNull();
  });

  it("is not there when approving does not help", async () => {
    fakeApi({ [`GET ${PATH}/results`]: RESULTS, [`GET ${PATH}`]: approved({ state: "live", notice: "The website could not be read since 2026-12-24." }) });
    render(<SiteManager domain={DOMAIN} />);
    await screen.findByText(/could not be read/);
    // Nothing to press there, so the page keeps its own main action.
    expect(within(screen.getByRole("main")).getByRole("link", { name: "Open the agent's page" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check and approve" })).toBeNull();
  });
});
