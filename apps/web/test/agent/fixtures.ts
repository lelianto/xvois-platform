export const NOW = Date.parse("2026-12-24T00:00:00.000Z");

export const SITE_MANIFEST = {
  networks: [{ name: "xvois_com", front_man: "xvois_com_assistant", hocon: "xvois_com.network.json" }],
  allowed_peers: ["https://acmemail.example"],
};

export const SITE_NETWORK = {
  link_labels: { "https://acmemail.example/acmemail_example": "AcmeMail" },
  tools: [
    {
      name: "xvois_com_assistant",
      function: { description: "Answers questions.", parameters: { type: "object", properties: { request: { type: "string" } } } },
      instructions: "You are the assistant for XVOIS.",
      tools: ["xvois_com_catalog", "list_published_offers", "https://acmemail.example/acmemail_example"],
    },
    {
      name: "xvois_com_catalog",
      function: {
        description: "Lists published offers.",
        parameters: { type: "object", properties: { request: { type: "string" } }, required: ["request"] },
      },
      instructions: "You are the catalog agent for XVOIS.",
      tools: [],
    },
    { name: "list_published_offers", toolbox: "list_published_offers" },
  ],
};

export const PARTNER_MANIFEST = {
  networks: [{ name: "acmemail_example", front_man: "acmemail_example_assistant", hocon: "acmemail_example.network.json" }],
  allowed_peers: [],
};

export const PARTNER_NETWORK = {
  tools: [
    {
      name: "acmemail_example_assistant",
      function: { description: "Answers questions about AcmeMail." },
      instructions: "You are the assistant for AcmeMail.",
      tools: ["list_published_offers", "https://third.example/other"],
    },
    { name: "list_published_offers", toolbox: "list_published_offers" },
  ],
};

export function offer(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "offer_start",
    title: "Start",
    price: { priceType: "fixed", billingUnit: "per_month", amount: { amount: 99000, currency: "IDR" }, tax: { included: false } },
    availability: { state: "unknown", checkedAt: "2026-12-23T00:00:00.000Z" },
    observedAt: "2026-12-23T00:00:00.000Z",
    validUntil: "2027-01-20T00:00:00.000Z",
    ...overrides,
  };
}

export const PARTNER_OFFERS = { schemaVersion: "0.1.0", site: { url: "https://acmemail.example/", title: "AcmeMail" }, offers: [offer()] };

export type Route = unknown | ((url: string) => Response | Promise<Response>);

/** A fetch that answers only the given URLs and records every call. */
export function fakeFetch(routes: Record<string, Route>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    if (!(url in routes)) return new Response("not found", { status: 404 });
    const route = routes[url];
    if (typeof route === "function") return (route as (url: string) => Response | Promise<Response>)(url);
    return Response.json(route);
  };
  return { impl: impl as typeof fetch, calls };
}

export const PARTNER_ROUTES: Record<string, Route> = {
  "https://acmemail.example/agent-manifest.json": PARTNER_MANIFEST,
  "https://acmemail.example/acmemail_example.network.json": PARTNER_NETWORK,
  "https://acmemail.example/.well-known/xvois-offers.json": PARTNER_OFFERS,
};
