import type { Offer } from "@xvois/compiler";
import { describe, expect, it } from "vitest";
import { type ApprovedContent, answerFromSite, answerWithSelector } from "../src/site-agent.js";

const url = "https://post.example/";
const offer = (title: string, amount: number, description: string, billingUnit = "per_month") =>
  ({
    id: title.toLowerCase(),
    title,
    description,
    price: { priceType: "fixed", amount: { amount, currency: "USD" }, billingUnit, tax: { treatment: "included" }, fees: [] },
    source: { url },
  }) as unknown as Offer;
const page = (text: string) => ({ url, title: "Post", text, observedAt: "2026-12-28T08:00:00.000Z" });
const LIMITS = "# Limits\nNew accounts start at 100 emails a day, which helps keep your email out of spam.";
/** The website states what its prices include, as the page that a price was read from does. */
const site = (...offers: Offer[]): ApprovedContent => ({
  offers,
  pages: [page([LIMITS, ...offers.map(({ title, description }) => `# ${title}\n${description}`)].join("\n"))],
});
const ask = (question: string, content: ApprovedContent) => answerFromSite(question, content, "Post");

/** The shapes of acmemail.example and lumewatch.example. */
const credits = site(
  offer("Grow", 3490, "50,000 emails, $0.0698 per email, Top up", "once"),
  offer("Scale", 6790, "100,000 emails, $0.0679 per email, Top up", "once"),
  offer("Start", 990, "10,000 emails, $0.099 per email, Top up", "once"),
);
const monitors = site(
  offer("Agency", 4900, "For many clients., / month, 75 monitors per workspace, Up to 10 monitors checked every minute, Choose"),
  offer("Free", 0, "/ month, 3 monitors per workspace, Checks every 15 minutes, Sign up"),
  offer("Starter", 900, "/ month, 10 monitors per workspace, Up to 2 monitors checked every minute, Choose"),
  offer("Team", 1900, "/ month, 25 monitors per workspace, Up to 5 monitors checked every minute, Choose"),
);

describe("which plan fits an amount", () => {
  it.each([
    ["Which plan do I need to send 50,000 emails a month?", credits, "grow"],
    ["Paket mana yang cocok untuk 50.000 email per bulan?", credits, "grow"],
    ["Berapa harga untuk 50 ribu email?", credits, "grow"],
    ["How much for 50k emails?", credits, "grow"],
    ["50,000 emails?", credits, "grow"],
    ["Which plan for more than 50,000 emails?", credits, "scale"],
    ["Which plan do I need for 60 monitors?", monitors, "agency"],
    ["Which plan do I need for 10 monitors?", monitors, "starter"],
    ["Saya butuh paket untuk 11 monitor", monitors, "team"],
    ["What is the best plan for 2 monitors?", monitors, "free"],
  ])("%s", (question, content, id) => {
    expect(ask(question, content)).toMatchObject({ answered: true, offerIds: [id], sources: [url] });
  });

  it("quotes the amount that the seller states, and says when a price is paid only once", () => {
    const monthly = ask("Which plan do I need to send 50,000 emails a month?", credits);
    expect(monthly.text).toContain('"50,000 emails"');
    expect(monthly.text).toContain("paid once");
    expect(ask("How much for 50,000 emails?", credits).text).not.toContain("paid once");
    expect(ask("Which plan do I need for 60 monitors?", monitors).text).toContain('"75 monitors per workspace"');
  });

  it("uses only an amount that an approved page states, because an approved price does not cover its description", () => {
    const answer = ask("Which plan do I need for 60 monitors?", { ...monitors, pages: [page(LIMITS)] });
    expect(answer.answered).toBe(false);
    expect(answer.text).not.toContain("75 monitors");
  });

  it("does not claim a plan when none is large enough, and shows the largest", () => {
    expect(ask("Which plan do I need for 200 monitors?", monitors)).toMatchObject({ answered: false, offerIds: ["agency"] });
    expect(ask("Paket mana untuk 1 juta email?", credits)).toMatchObject({ answered: false, offerIds: ["scale"] });
  });

  it("does not claim a plan when the question has a condition that the price does not state", () => {
    for (const question of [
      "Which plan do I need for 50,000 marketing emails?",
      "Which plan is under $20 for 50,000 emails?",
      "Which plan has 50,000 emails and 5 users?",
      "Which plan do I need to send 50,000 emails a day?",
      "Which plan do I need to send 50,000 emails a year?",
      "Which plan do I need to send 50,000 emails a week?",
    ]) {
      expect(ask(question, credits).answered, question).toBe(false);
    }
  });

  it("reads an amount only where it is all that the seller says there", () => {
    const vague = site(
      offer("Dedicated", 3000, "Available to customers exceeding, 3,000, emails sent per day"),
      offer("Basic", 1500, "Starting at, 10,000, emails/month., Extra emails @ $, 1.80, / 1,000"),
      offer("Fast", 500, "Up to 90 emails checked every minute"),
    );
    expect(ask("Which plan do I need for 85 emails?", vague).answered).toBe(false);
  });

  it("reads the period, also from the name of a price", () => {
    const tiers = site(
      offer("Mail · Pro · 50,000 emails/mo", 2000, "50,000, Overage (per 1,000): $0.90"),
      offer("Mail · Scale · 100,000 emails/mo", 9000, "100,000"),
      offer("Mail · Pro · 100,000 emails/mo", 3500, "100,000"),
      offer("Burst", 100, "90,000 emails per day"),
    );
    const answer = ask("Which plan do I need for 80,000 emails a month?", tiers);
    expect(answer).toMatchObject({ answered: true, offerIds: ["mail · pro · 100,000 emails/mo"] });
    expect(ask("Which plan do I need for 80,000 emails a day?", tiers)).toMatchObject({ answered: true, offerIds: ["burst"] });
  });

  it("needs no model, and shows a model what a price includes for other questions", async () => {
    const seen: string[][] = [];
    const select = async ({ excerpts }: { excerpts: string[] }) => {
      seen.push(excerpts);
      return { answered: false, picks: [] };
    };
    expect(await answerWithSelector("Which plan do I need for 60 monitors?", monitors, "Post", select)).toMatchObject({
      answered: true,
      offerIds: ["agency"],
    });
    expect(seen).toHaveLength(0);
    await answerWithSelector("Which plan do I need for 60 websites?", monitors, "Post", select);
    expect(seen[0]?.[0]).toContain("75 monitors per workspace");
  });
});
