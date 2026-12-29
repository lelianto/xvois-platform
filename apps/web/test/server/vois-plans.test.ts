import { expect, it } from "vitest";
import { checkedPlan } from "../../lib/server/vois-plans";

const check = (page: string, plan: { name: string; price: number; quote: string; currency?: string }) =>
  checkedPlan(page, { currency: "USD", ...plan }, "Watcher");

it("takes the price for each month, and not the lower one beside it for a year in advance", () => {
  const page = "Solo\nMonitor tier 10 monitors\n$10$9/month\nGood for freelancers.\nTeam\n$41$35/month";
  expect(check(page, { name: "Solo", price: 9, quote: "$10$9/month" })).toEqual({
    title: "Solo",
    amount: 1_000,
    currency: "USD",
    period: "per_month",
    startsAt: false,
  });
});

it("refuses what the page does not say", () => {
  const page = "Solo\n$10 per month\nStatus page add-on";
  expect(check(page, { name: "Solo", price: 5, quote: "$5 per month" })).toBeUndefined();
  expect(check(page, { name: "Solo", price: 5, quote: "$10 per month" })).toBeUndefined();
  expect(check(page, { name: "Solo", price: 10, quote: "$10 per month", currency: "EUR" })).toBeUndefined();
  expect(check(page, { name: "Cheapest plan on earth", price: 10, quote: "$10 per month" })?.title).toBe("Watcher");
});

it("refuses a price for each month that is paid by the year", () => {
  expect(check("Starting at $9/ mo\nTotal $108/yr", { name: "", price: 9, quote: "Starting at $9/ mo" })).toBeUndefined();
  expect(check("$9 a month, billed annually", { name: "", price: 9, quote: "$9 a month, billed annually" })).toBeUndefined();
});

it("takes the price for each month when the page also names the one paid by the year", () => {
  const quote = "$10/month $9/month paid annually";
  expect(check(`Web Uptime ${quote}`, { name: "Web Uptime", price: 10, quote })).toMatchObject({ amount: 1_000, period: "per_month" });
  expect(check("$9/month, $108 a year", { name: "", price: 9, quote: "$9/month, $108 a year" })).toBeUndefined();
});

it("says that a price for each unit, or a lowest price, can become higher", () => {
  expect(check("Business\n$2/monitor per month", { name: "Business", price: 2, quote: "$2/monitor per month" })).toMatchObject({
    title: "Business (per monitor)",
    amount: 200,
    startsAt: true,
  });
  expect(
    check("Pro mulai Rp1.300.000 per bulan", { name: "Pro", price: 1_300_000, currency: "IDR", quote: "mulai Rp1.300.000 per bulan" }),
  ).toMatchObject({
    amount: 1_300_000,
    startsAt: true,
  });
  expect(check("Lamp $12.50 in stock", { name: "Lamp", price: 12.5, quote: "Lamp $12.50" })).toMatchObject({
    amount: 1_250,
    period: "once",
  });
});
