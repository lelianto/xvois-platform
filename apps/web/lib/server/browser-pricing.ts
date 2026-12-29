import { setTimeout as delay } from "node:timers/promises";
import { type Money, readPriceText } from "@xvois/compiler";
import type { Locator, Page } from "playwright-core";

interface Fields {
  plan: string;
  price: string;
  volume: string;
  terms?: string;
}

interface BrowserPriceInput {
  page: Page;
  card: Locator;
  source: string;
  plan: string;
  currency: string;
  unit: "contacts";
  quantity: number;
  fields: Fields;
  timeoutMs?: number;
  getSelected: (timeoutMs: number) => Promise<number>;
  choose: (quantity: number, timeoutMs: number) => Promise<void>;
}

type ReviewReason = "read_in_progress" | "selection_unavailable" | "unconfirmed_update" | "unsupported_price" | "source_changed";
interface PriceContext {
  plan: string;
  quantity: number;
  unit: "contacts";
  source: string;
}

export type BrowserPriceResult = PriceContext &
  (
    | {
        status: "observed";
        price: Money;
        billingUnit: "per_month";
        terms?: string;
        observedAt: string;
        evidence: { price: string; volume: string };
      }
    | { status: "review"; reason: ReviewReason }
  );

interface PendingSelection {
  plan: string;
  source: string;
  documentStarted: number;
  quantity: number;
  priorAmount: number;
  priorTerms?: string;
}

interface PageReadState {
  active: boolean;
  pending?: PendingSelection;
}

const pageStates = new WeakMap<Page, PageReadState>();

function snapshot(card: Locator, fields: Fields, timeout: number) {
  return card.evaluate(
    (root, selectors) => {
      const visible: Partial<Record<keyof Fields, string>> = {};
      for (const field of ["plan", "price", "volume", "terms"] as const) {
        const selector = selectors[field];
        if (!selector) continue;
        const pattern =
          field === "volume"
            ? /^(?:for up to )?[\d,]+ contacts$/i
            : field === "terms"
              ? /^and up to [\d,]+ emails\s*\/\s*month$/i
              : undefined;
        const texts = Array.from(root.querySelectorAll<HTMLElement>(selector))
          .filter((element) => element.checkVisibility({ checkVisibilityCSS: true, opacityProperty: true }))
          .map((element) => element.innerText.replace(/\s+/g, " ").trim())
          .filter((value) => value && (!pattern || pattern.test(value)));
        if (texts.length === 1) visible[field] = texts[0];
      }
      return { documentStarted: performance.timeOrigin, ...visible };
    },
    fields,
    { timeout },
  );
}

function priceReading(text: string | undefined, currency: string) {
  const reading = readPriceText(text ?? "", { dollarCurrency: currency === "USD" ? currency : null });
  return reading.priceType === "fixed" && reading.billingUnit === "per_month" && reading.amount?.currency === currency
    ? reading.amount
    : undefined;
}

function volumeReading(text: string | undefined): number {
  const number = /^(?:for up to )?(\d+|\d{1,3}(?:,\d{3})+) contacts$/i.exec(text ?? "")?.[1];
  return number === undefined ? Number.NaN : Number(number.replaceAll(",", ""));
}

/** Read one configured public calculator. A new selection with no price update stays in review. */
export async function readBrowserPrice(input: BrowserPriceInput): Promise<BrowserPriceResult> {
  const { page, plan, quantity, unit, source } = input;
  const state = pageStates.get(page) ?? { active: false };
  if (state.active) return { plan, quantity, unit, source, status: "review", reason: "read_in_progress" };
  pageStates.set(page, state);
  state.active = true;
  try {
    return await readConfiguredPrice(input, state);
  } finally {
    state.active = false;
  }
}

async function readConfiguredPrice(input: BrowserPriceInput, state: PageReadState): Promise<BrowserPriceResult> {
  const { page, card, fields, plan, quantity, unit, currency, source } = input;
  const context = { plan, quantity, unit, source };
  const review = (reason: ReviewReason): BrowserPriceResult => ({ ...context, status: "review", reason });
  const deadline = Date.now() + (input.timeoutMs ?? 5000);
  const remaining = () => Math.max(1, deadline - Date.now());
  if (page.url() !== source) return review("source_changed");
  if (!Number.isSafeInteger(quantity) || quantity <= 0) return review("selection_unavailable");

  let documentStarted: number;
  try {
    const before = await snapshot(card, fields, remaining());
    documentStarted = before.documentStarted;
    const previous = await input.getSelected(remaining());
    if (before.plan !== plan || !Number.isSafeInteger(previous) || previous <= 0) return review("selection_unavailable");
    if (state.pending?.documentStarted !== documentStarted) state.pending = undefined;
    if (state.pending && (state.pending.quantity !== quantity || state.pending.plan !== plan || state.pending.source !== source)) {
      return review("unconfirmed_update");
    }
    if (previous !== quantity) {
      const prior = priceReading(before.price, currency);
      if (!prior || volumeReading(before.volume) !== previous) return review("unconfirmed_update");
      state.pending ??= { plan, source, documentStarted, quantity, priorAmount: prior.amount, priorTerms: before.terms };
      await input.choose(quantity, remaining());
    }
  } catch {
    return review(page.url() === source ? "selection_unavailable" : "source_changed");
  }

  let reason: ReviewReason = "unconfirmed_update";
  while (Date.now() < deadline) {
    if (page.url() !== source) return review("source_changed");
    try {
      const selected = await input.getSelected(remaining());
      const current = await snapshot(card, fields, remaining());
      if (page.url() !== source || current.documentStarted !== documentStarted) return review("source_changed");
      if (selected === quantity && current.plan === plan && volumeReading(current.volume) === quantity) {
        const price = priceReading(current.price, currency);
        reason = price ? "unconfirmed_update" : "unsupported_price";
        if (current.price && current.volume && price && price.amount !== state.pending?.priorAmount) {
          const terms = current.terms === state.pending?.priorTerms ? undefined : current.terms;
          state.pending = undefined;
          return {
            ...context,
            status: "observed",
            price,
            billingUnit: "per_month",
            observedAt: new Date().toISOString(),
            ...(terms ? { terms } : {}),
            evidence: { price: current.price, volume: current.volume },
          };
        }
      }
    } catch {
      return review(page.url() === source ? "unconfirmed_update" : "source_changed");
    }
    await delay(Math.min(40, remaining()));
  }
  return review(reason);
}
