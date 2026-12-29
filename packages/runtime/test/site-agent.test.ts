import type { Offer } from "@xvois/compiler";
import type { SitePage } from "@xvois/trust";
import { describe, expect, it } from "vitest";
import { type ApprovedContent, answerFromSite } from "../src/site-agent.js";

const url = "https://post.example/";
const page = (text: string): SitePage => ({ url, title: "Post", text, observedAt: "2026-12-28T08:00:00.000Z" });
const offer = (title: string, amount: number) =>
  ({
    id: title.toLowerCase(),
    title,
    price: { priceType: "fixed", amount: { amount, currency: "USD" }, billingUnit: "per_month", tax: { treatment: "included" }, fees: [] },
    source: { url },
  }) as unknown as Offer;
const site = (text: string, offers: Offer[] = []): ApprovedContent => ({ offers, pages: [page(text)] });
const ask = (question: string, content: ApprovedContent) => answerFromSite(question, content, "Post");

/** Enough other text that the words of a question are neither rare nor everywhere by accident. */
const FILLER = [
  "# Setup\nCreate a key in the dashboard and send one request to the API.",
  "# Domains\nAdd the records we show you, then press the button to check them again.",
  "# Webhooks\nWe call your address after every event and sign the body with your secret.",
].join("\n");

describe("a quote that does not answer", () => {
  it("does not count when it misses a word that the question turns on", () => {
    const content = site(
      `${FILLER}\n# Security alerts\nA new sign-in, a changed password, a new payment method.\n# Delivery\nThe provider accepts your message.`,
    );
    expect(ask("Which payment methods do you accept?", content).answered).toBe(false);
  });

  it("counts when the page answers the same question", () => {
    const content = site(`${FILLER}\n# What payment methods do you accept?\nWe take Visa and PayPal.`);
    expect(ask("Which payment methods do you accept?", content)).toMatchObject({ answered: true, sources: [url] });
  });

  it("does not count when the question names an amount that the quote does not", () => {
    const content = site(`${FILLER}\n# Free messages\nMessages up to 1 MiB, up to 100 messages per day for free.`);
    expect(ask("Can I send 1 million messages per day?", content).answered).toBe(false);
    expect(ask("Bisa kirim 1 juta pesan per hari?", content).answered).toBe(false);
  });

  it("reads one amount in the ways that people write it", () => {
    const content = site(`${FILLER}\n# Limits\nYou can send at most 1,000,000 messages a day.`);
    for (const amount of ["1 million", "1000000", "1.000.000", "1m"]) {
      expect(ask(`Can I send ${amount} messages a day?`, content).answered, amount).toBe(true);
    }
  });

  it("does not count when it only holds the words of a button", () => {
    const content = site(
      `${FILLER}\n# Ready to start?\nCreate a free account\n# Allowance\nThe first 6,000 messages are free for 90 days.`,
    );
    const answer = ask("Is there a free plan?", content);
    expect(answer.answered).toBe(true);
    expect(answer.text).toContain("6,000 messages");
    expect(answer.text).not.toContain("Create a free account");
    expect(ask("Is there a free plan?", site(`${FILLER}\n# Ready to start?\nCreate a free account`)).answered).toBe(false);
  });

  it("counts when the owner stated it in a few words", () => {
    const stated = { ...page("Pets welcome in garden rooms"), stated: true };
    expect(ask("Are pets welcome?", { offers: [], pages: [page(FILLER), stated] }).answered).toBe(true);
    expect(ask("Are pets welcome?", { offers: [], pages: [page(FILLER), { ...stated, stated: false }] }).answered).toBe(false);
  });

  it("does not count when the question asks for a number and the quote has none", () => {
    const words = `${FILLER}\n# Monitors\nMonitors watch your pages and tell your team.`;
    expect(ask("How many monitors do I get?", site(words)).answered).toBe(false);
    const both = ask("How many monitors do I get?", site(`${words}\n# Size\nYou get 10 monitors in each workspace.`));
    expect(both.answered).toBe(true);
    expect(both.text).toContain("10 monitors");
  });

  it("does not count when it only repeats the question", () => {
    const long = "I bought a server for my company last month and I would like to know more about this. Can I get a refund?";
    expect(ask("Can I get a refund?", site(`${FILLER}\n${long}`)).answered).toBe(false);
    const answer = ask("Can I get a refund?", site(`${FILLER}\n${long}\nYes, within 14 days.\nWe also sell mugs.`));
    expect(answer.answered).toBe(true);
    expect(answer.text).toContain("within 14 days");
  });

  it("does not count when the question asks for a person and the quote names nobody", () => {
    expect(ask("Who is behind Post?", site(`${FILLER}\n# Workers\nWorkers behind your bridge get the event.`)).answered).toBe(false);
    expect(ask("Siapa pendiri Post?", site(`${FILLER}\n# Customers\nThis saves us hours. Ana Lee, founder of Bakery.`)).answered).toBe(
      false,
    );
    const praise = "Ana Lee, Co-Founder, Bakery. Since we work with Post, no order falls through the cracks.";
    expect(ask("Who founded Post?", site(`${FILLER}\n# Customers\n${praise}`)).answered).toBe(false);
    expect(ask("Who is behind Post?", site(`${FILLER}\n# Ana Lee\nFounder and CEO of Post since 2020.`)).answered).toBe(true);
    expect(ask("Who founded Post?", site(`${FILLER}\n# About\nPost was founded by Ana Lee in 2020.`)).answered).toBe(true);
  });
});

describe("a question about something else than the price", () => {
  const offers = [offer("Starter", 900), offer("Pro", 1900)];

  it("does not get the price list because it says subscription", () => {
    for (const question of ["Bagaimana cara membatalkan langganan?", "How do I cancel my subscription?"]) {
      const answer = ask(question, site(FILLER, offers));
      expect(answer, question).toMatchObject({ answered: false, offerIds: [] });
      const known = ask(question, site(`${FILLER}\n# Cancel a subscription\nOpen Billing and choose Cancel.`, offers));
      expect(known.answered, question).toBe(true);
      expect(known.text).toContain("Open Billing");
    }
  });

  it("still gets the price list when it asks for prices, plans or packages", () => {
    for (const question of ["Berapa harganya?", "What plans do you have?", "Ada paket apa saja?", "How much is it per month?"]) {
      expect(ask(question, site(FILLER, offers)), question).toMatchObject({ answered: true, offerIds: ["starter", "pro"] });
    }
  });

  it("adds what the page says about a named price when the price alone leaves the question open", () => {
    const content = site(`${FILLER}\n# Starter\n10 monitors per workspace.\n# Pro\n25 monitors per workspace.`, offers);
    for (const question of ["How many monitors are in the Starter plan?", "Berapa monitor di paket Starter?"]) {
      const answer = ask(question, content);
      expect(answer.answered, question).toBe(true);
      expect(answer.text).toContain("10 monitors per workspace");
      expect(answer.text).not.toContain("25 monitors");
    }
    expect(ask("Berapa monitor di paket Starter?", site(FILLER, offers))).toMatchObject({ answered: false, offerIds: ["starter"] });
  });
});

describe("words", () => {
  it("prefers a quote that names the seller", () => {
    const content = site(
      `${FILLER}\n# History\nSMTP is a very old protocol.\n# Connection\nWith Post you send over HTTPS and there is no SMTP relay.`,
    );
    expect(ask("Do you support SMTP?", content).text.split("\n")[1]).toContain("no SMTP relay");
  });

  it("leaves out the verbs that only frame a question", () => {
    const content = site(`${FILLER}\n# Payment methods\nVisa and PayPal.\n# Metode pembayaran\nTransfer bank dan kartu kredit.`);
    expect(ask("Metode pembayaran apa saja yang bisa dipakai?", content).answered).toBe(true);
    const devices = site(`${FILLER}\n# Perangkat\nPrinter Bluetooth dan printer LAN, sampai 3 unit.`);
    expect(ask("Apakah mendukung printer bluetooth?", devices).answered).toBe(true);
    expect(ask("Apakah kalian menjual printer?", devices).answered).toBe(true);
    expect(ask("Apakah kalian menjual laptop?", devices).answered).toBe(false);
    expect(ask("Which payment method can I use?", content).answered).toBe(true);
  });

  it("knows what a refund is in Indonesian, and that returning goods is something else", () => {
    expect(ask("Apakah bisa refund?", site(`${FILLER}\n# Stok\nCatat pengembalian barang dari toko ke gudang.`)).answered).toBe(false);
    expect(ask("Apakah bisa refund?", site(`${FILLER}\n# Batal\nPengembalian dana diproses dalam 14 hari.`)).answered).toBe(true);
  });

  it("starts with the answer when the website asks the same question itself", () => {
    const content = site(
      `# Sent from your own domain\nPost sends every message from your own domain.\n${FILLER}\n# Questions\nDo I need my own domain? For real messages, yes.`,
    );
    expect(ask("Do I need my own domain?", content).text.split("\n")[1]).toContain("For real messages, yes.");
  });

  it("finds how often something happens and how to reach the seller", () => {
    const content = site(`${FILLER}\n# Checks\nWe check your website every 5 minutes.\n# Contact\nWrite to help@post.example.`);
    expect(ask("How often do you check my website?", content)).toMatchObject({ answered: true });
    expect(ask("Bagaimana cara menghubungi kalian?", content).text).toContain("help@post.example");
  });

  it("does not count when a long question turns on a word that the website never uses", () => {
    const content = site(`${FILLER}\n# Support\nThe Pro plan includes phone support on working days from 9 to 17.`);
    expect(ask("Does the Pro plan include phone support on weekends?", content).answered).toBe(false);
    expect(ask("Does the Pro plan include phone support?", content).answered).toBe(true);
  });

  it("does not answer a question about a year with text about a month", () => {
    const content = site(`${FILLER}\n# Payment\nYou can pay by credit card or bank transfer. Invoices are sent every month.`);
    expect(ask("Can I pay every year by credit card?", content).answered).toBe(false);
    expect(ask("Bisa bayar tahunan pakai credit card?", content).answered).toBe(false);
    expect(ask("Can I pay by credit card?", content).answered).toBe(true);
  });

  it("finds what the seller works with, and for how long", () => {
    const content = site(
      `${FILLER}\n# Integrations\nPost connects to Slack and WhatsApp. There is no Microsoft Teams integration.\n# Data\nWe make a backup every day and keep it for 30 days.`,
    );
    for (const question of ["Do you integrate with Slack?", "Does it work with Microsoft Teams?", "How long do you keep backups?"]) {
      expect(ask(question, content).answered, question).toBe(true);
    }
    expect(ask("Does it work with Telegram?", content).answered).toBe(false);
  });
});
