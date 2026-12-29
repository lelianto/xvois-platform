/** The made-up searches on the home page. Texts, prices and timing are here, so the drawing holds none of them. */

export interface ExampleShop {
  name: string;
  /** The whole price in dollars. */
  price: number;
  /** When its agent answers, in milliseconds after all of them were asked. */
  takes: number;
  /** Why it cannot sell now, in two words. */
  full?: string;
}

export interface SearchExample {
  id: "shoes" | "hotel" | "email";
  label: string;
  request: string;
  /** What is searched for, as the query of a request. */
  query: string;
  /** The budget in dollars. */
  limit: number;
  /** What the sellers are called. */
  sellers: string;
  shops: readonly [ExampleShop, ExampleShop, ExampleShop];
  compare: string;
  chosen: string;
  offer: { id: string; title: string; quantity: number };
}

export const SEARCH_EXAMPLES: readonly SearchExample[] = [
  {
    id: "shoes",
    label: "Shoes",
    request: "Running shoes, max $80",
    query: "running shoes",
    limit: 80,
    sellers: "shops",
    shops: [
      { name: "stride.example", price: 69, takes: 1_000 },
      { name: "runhouse.example", price: 95, takes: 2_900 },
      { name: "tempo.example", price: 78, takes: 1_900 },
    ],
    compare: "Compare price and stock",
    chosen: "stride.example costs the least",
    offer: { id: "road-runner", title: "Running shoes", quantity: 1 },
  },
  {
    id: "hotel",
    label: "Hotel",
    request: "Hotel, 3 nights, max $400",
    query: "double room",
    limit: 400,
    sellers: "hotels",
    shops: [
      { name: "grand.example", price: 480, takes: 1_400 },
      { name: "hillview.example", price: 330, takes: 2_100, full: "No room" },
      { name: "seaside.example", price: 360, takes: 3_000 },
    ],
    compare: "Compare price and rooms",
    chosen: "hillview.example has no free room",
    offer: { id: "double-room", title: "Double room, 3 nights", quantity: 3 },
  },
  {
    id: "email",
    label: "Email",
    request: "50,000 emails, max $30",
    query: "email sending",
    limit: 30,
    sellers: "services",
    shops: [
      { name: "inkpost.example", price: 29, takes: 2_400 },
      { name: "paperjet.example", price: 24, takes: 1_200 },
      { name: "carrier.example", price: 39, takes: 3_000 },
    ],
    compare: "Compare price and limits",
    chosen: "paperjet.example costs the least",
    offer: { id: "growth-plan", title: "50,000 emails a month", quantity: 1 },
  },
];

export const SEARCH_STEPS = ["read", "find", "ask", "compare", "quote", "check"] as const;
export type SearchStep = (typeof SEARCH_STEPS)[number];
export type SearchPhase = "type" | SearchStep | "done";

/** One moment of the search. It lasts `ms`, and nothing in the log or on the map changes state before the next one. */
export interface SearchBeat {
  phase: SearchPhase;
  ms: number;
  /** The shops that have answered, by their place in the list. */
  answered: readonly number[];
}

export const overBudget = ({ limit }: SearchExample, shop: ExampleShop) => shop.price > limit;

/** The cheapest shop that fits the budget and can sell now. */
export function winnerOf(example: SearchExample): number {
  const fits = example.shops.filter((shop) => !shop.full && !overBudget(example, shop));
  const best = fits.reduce((a, b) => (b.price < a.price ? b : a));
  return example.shops.indexOf(best);
}

/** The time before the first answer, between the answers, and a moment to read the last one. */
function answers(example: SearchExample): SearchBeat[] {
  const order = example.shops.map((_, index) => index).sort((a, b) => shopAt(example, a).takes - shopAt(example, b).takes);
  let from = 0;
  const beats = order.map((shop, index): SearchBeat => {
    const { takes } = shopAt(example, shop);
    const ms = takes - from;
    from = takes;
    return { phase: "ask", ms, answered: order.slice(0, index) };
  });
  return [...beats, { phase: "ask", ms: 500, answered: order }];
}

export function shopAt(example: SearchExample, index: number): ExampleShop {
  return example.shops[index] ?? example.shops[0];
}

/** The whole search as one list. The clock walks through it, and everything on the screen follows from where it is. */
export function searchBeats(example: SearchExample): SearchBeat[] {
  const all = example.shops.map((_, index) => index);
  return [
    { phase: "type", ms: 1_400, answered: [] },
    { phase: "read", ms: 900, answered: [] },
    { phase: "find", ms: 1_400, answered: [] },
    ...answers(example),
    { phase: "compare", ms: 1_200, answered: all },
    { phase: "quote", ms: 1_200, answered: all },
    { phase: "check", ms: 1_000, answered: all },
    { phase: "done", ms: 3_000, answered: all },
  ];
}
