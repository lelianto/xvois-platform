import type { Offer } from "@xvois/compiler";
import { expect, it, vi } from "vitest";
import type { Seller } from "../../lib/server/sellers";
import { offersThatFit } from "../../lib/server/vois-shop";
import type { VoisNeed } from "../../lib/vois-shop";

const need = (product: string, ...alsoCalled: string[]): VoisNeed => ({
  product,
  alsoCalled,
  pieces: null,
  grams: null,
  budget: null,
  city: null,
  deadline: null,
});

function listed(name: string, page: string, ...offers: Array<[title: string, description: string]>) {
  const sold = offers.map(([title, description]) => ({ title, description }) as Offer);
  const seller = {
    name,
    domain: `${name.toLowerCase()}.example`,
    bundle: { manifest: {} },
    approved: () => ({ offers: sold, pages: [{ text: page }] }),
  } as unknown as Seller;
  return sold.map((offer) => ({ seller, offer, quantity: 1 }));
}
const MAIL = listed(
  "AcmeMail",
  "Transactional email API for your app.",
  ["Start", "10,000 emails, Rp9.9 per email, Top up"],
  ["Grow", "50,000 emails, Top up"],
);
const SHOP = listed("Senja", "Coffee beans, and a guide to choose a coffee grinder.", ["Gayo arabica", "250 g of beans"]);
const titles = async (...input: Parameters<typeof offersThatFit>) => (await offersThatFit(...input)).map(({ offer }) => offer.title);

it("finds the plan of a joined seller when only its page says what the seller does", async () => {
  expect(await titles(need("transactional email service", "layanan email transaksional"), [...MAIL, ...SHOP])).toEqual(["Start", "Grow"]);
});

it("does not take an offer for something that only the page of its seller mentions", async () => {
  expect(await titles(need("coffee grinder"), SHOP)).toEqual([]);
});

it("lets the model decide about offers that do not say it themselves", async () => {
  const judge = vi.fn(async () => [0]);
  expect(await titles(need("transactional email"), MAIL, judge)).toEqual(["Start"]);
  expect(judge.mock.calls[0]).toEqual([
    expect.anything(),
    [
      expect.objectContaining({ page: expect.stringContaining("Transactional email API"), seller: "acmemail.example", offer: "Start" }),
      expect.objectContaining({ offer: "Grow" }),
    ],
  ]);
});

it("needs no model for an offer that says it, and goes on by words when the model fails", async () => {
  const judge = vi.fn(async () => undefined);
  expect(await titles(need("arabica"), SHOP, judge)).toEqual(["Gayo arabica"]);
  expect(judge).not.toHaveBeenCalled();
  expect(await titles(need("transactional email"), MAIL, judge)).toEqual(["Start", "Grow"]);
});
