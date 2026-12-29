import type { AiProvider } from "@xvois/ai";
import { XvoisError } from "@xvois/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createVoisChat, createVoisJudge, type VoisHeard, type VoisTurn } from "../../lib/server/vois-chat";
import { answerVois } from "../../lib/server/vois-shop";
import { spokenChoice, spokenOffers, type VoisNeed, type VoisOffer } from "../../lib/vois-shop";

const OFFER: VoisOffer = {
  kind: "catalog",
  id: "offer_start",
  seller: "AcmeMail",
  domain: "acmemail.example",
  title: "Start",
  quantity: 1,
  packGrams: null,
  currency: "IDR",
  period: "per_month",
  items: 99_000,
  shipping: 0,
  tax: null,
  total: 99_000,
  stock: "unknown",
  source: "https://acmemail.example/",
  checkedAt: "2026-12-28T00:00:00.000Z",
  sponsored: false,
  handoff: "https://acmemail.example/",
};

const NEED: VoisNeed = { product: "email", pieces: null, grams: null, budget: null, city: null, deadline: null };

beforeEach(() => void vi.spyOn(console, "error").mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

const find = vi.fn(async (need: VoisNeed) => ({ need, offers: [OFFER], web: "ok" as const }));
const heard = (message: string, more: Partial<VoisHeard> = {}): VoisHeard => ({ message, language: "id", earlier: [], shown: [], ...more });
const answer = (turn: VoisTurn | undefined, input: VoisHeard) => answerVois(input, { chat: async () => turn, find });

it("searches for what the model understood and writes the price itself", async () => {
  const result = await answer(
    { language: "id", action: "search", search: { product: "transactional email", budget: 150_000 }, say: "Harganya Rp1." },
    heard("cari email, seratus lima puluh ribuan lah"),
  );
  expect(find).toHaveBeenLastCalledWith(
    expect.objectContaining({
      product: "transactional email",
      budget: { amount: 150_000, currency: "IDR", billingUnit: "once" },
      anyPeriod: true,
    }),
  );
  expect(result.say).toBe("Pilihan saya Start dari AcmeMail. Total Rp99.000 per bulan.");
});

it("chooses and opens checkout only for offers on the screen", async () => {
  const shown = [spokenChoice(OFFER, "id"), "Pilihan saya Growth dari AcmeMail. Total Rp249.000 per bulan."];
  expect(await answer({ language: "id", action: "checkout" }, heard("beli itu", { shown }))).toMatchObject({ checkout: true });
  expect(await answer({ language: "id", action: "choose", number: 2 }, heard("yang kedua", { shown }))).toEqual({
    language: "id",
    say: shown[1],
    choose: 2,
  });
  expect(await answer({ language: "id", action: "choose", number: 3 }, heard("yang ketiga", { shown }))).not.toHaveProperty("choose");
  expect(await answer({ language: "id", action: "checkout" }, heard("beli itu"))).not.toHaveProperty("checkout");
});

it("never repeats an amount that no seller gave", async () => {
  const shown = [spokenChoice(OFFER, "id")];
  const say = async (text: string) => (await answer({ language: "id", action: "talk", say: text }, heard("berapa", { shown }))).say;
  expect(await say("Harganya Rp99.000 per bulan.")).toBe("Harganya Rp99.000 per bulan.");
  expect(await say("Sekitar 6 dolar 40 sen, atau Rp95.000.")).not.toContain("95.000");
});

it("names every seller when the buyer wants several, and says how many are missing", async () => {
  const other: VoisOffer = { ...OFFER, seller: "loops.so", domain: "loops.so", currency: "USD", items: 4_900, total: null, startsAt: true };
  await answer({ language: "id", action: "search", search: { product: "email", how_many: 5 } }, heard("carikan 5 layanan email"));
  const need = find.mock.lastCall![0];
  expect(need).toMatchObject({ count: 5, pieces: null });
  expect(spokenOffers({ need, offers: [OFFER, other], web: "ok" }, "id")).toBe(
    "Saya menemukan 2 pilihan dari 5 yang Anda minta: AcmeMail, Rp99.000 per bulan; loops.so, mulai USD 49.00 per bulan.",
  );
});

it("keeps what the model picks, in its order, and decides nothing without it", async () => {
  const websites = ["a", "b", "c"].map((name) => ({ url: `https://${name}.example/`, title: name }));
  const pick = (generateStructured: () => Promise<unknown>) =>
    createVoisJudge({ name: "test", model: "test", generateStructured } as unknown as AiProvider).websites(NEED, websites);
  expect(await pick(async () => ({ data: { numbers: [3, 1, 3, 9], others: ["d.example"] } }))).toEqual({
    picks: [2, 0],
    others: ["d.example"],
  });
  expect(await pick(async () => Promise.reject(new Error("down")))).toBeUndefined();
});

it("falls back to fixed rules without a model, and joins the reply to its own question", async () => {
  const first = await answer(undefined, heard("saya mau 2 kg"));
  expect(first).toEqual({ language: "id", say: "Barang atau layanan apa yang Anda cari?" });
  const earlier = [
    { author: "buyer" as const, text: "saya mau 2 kg" },
    { author: "vois" as const, text: first.say },
  ];
  expect((await answer(undefined, heard("kopi arabika", { earlier }))).result?.offers).toEqual([OFFER]);
  expect(find.mock.lastCall?.[0]).toMatchObject({ product: "kopi arabika", grams: 2000 });
});

it("leaves a model that does not answer alone for a minute", async () => {
  const clock = { now: 0 };
  const generateStructured = vi.fn(async () => Promise.reject(new XvoisError("REQUEST_CANCELLED", "Too slow.")));
  const chat = createVoisChat({ name: "test", model: "test", generateStructured } as unknown as AiProvider, () => clock.now);
  expect(await chat(heard("halo"))).toBeUndefined();
  expect(await chat(heard("halo"))).toBeUndefined();
  expect(generateStructured).toHaveBeenCalledOnce();
  clock.now = 61_000;
  await chat(heard("halo"));
  expect(generateStructured).toHaveBeenCalledTimes(2);
});

it("says why it found nothing when the connection searched too often", async () => {
  const limited = async (need: VoisNeed) => ({ need, offers: [], web: "limited" as const });
  const result = await answerVois(heard("cari email"), {
    chat: async () => ({ language: "id", action: "search", search: { product: "email" } }),
    find: limited,
  });
  expect(result.say).toContain("Sudah banyak pencarian dari koneksi Anda");
});
