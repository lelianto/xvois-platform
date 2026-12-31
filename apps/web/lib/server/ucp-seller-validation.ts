import { randomUUID } from "node:crypto";
import type { GuardedRequestOptions } from "@xvois/shared";
import { z } from "zod";
import { CHECKOUT_CAPABILITY, UCP_VERSION } from "../ucp-checkout";
import { checkoutPartners, loadUcpProfile, readSellerCheckout, sellerCheckoutRequest } from "./ucp-checkout";

const profileSchema = z.object({
  ucp: z.object({
    version: z.string(),
    services: z.object({
      "dev.ucp.shopping": z.array(z.object({ transport: z.string(), version: z.string(), endpoint: z.url() })),
    }),
    capabilities: z.object({ [CHECKOUT_CAPABILITY]: z.array(z.object({ version: z.string() })) }),
  }),
});

type Probe = { seller: string; key?: string; item?: string; amount?: number; currency?: string; profileOrigin?: string };
type Network = Pick<GuardedRequestOptions, "fetchImpl" | "resolver">;

function json(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("The merchant sent invalid JSON.");
  }
}

export async function validateUcpSeller(probe: Probe, network?: Network, pass: (step: string) => void = () => {}) {
  const { seller, key, item, amount, currency } = probe;
  const profile = await loadUcpProfile(seller, network);
  if (profile.status !== 200) throw new Error("The merchant profile did not return HTTP 200.");
  const parsed = profileSchema.safeParse(json(profile.text()));
  if (!parsed.success) throw new Error("The profile does not declare a UCP shopping REST service and Checkout capability.");
  const { ucp } = parsed.data;
  const rest = ucp.services["dev.ucp.shopping"].find((service) => service.transport === "rest" && service.version === UCP_VERSION);
  if (
    !rest ||
    ucp.version !== UCP_VERSION ||
    !ucp.capabilities[CHECKOUT_CAPABILITY].some((capability) => capability.version === UCP_VERSION)
  ) {
    throw new Error(`The profile must advertise UCP Checkout REST ${UCP_VERSION}.`);
  }
  const [endpoint] = Object.values(
    checkoutPartners(
      JSON.stringify({
        [seller]: { endpoint: rest.endpoint, key: key ?? "_".repeat(32), offer: "validation" },
      }),
    ),
  );
  if (!endpoint) throw new Error("A same-origin HTTPS endpoint and, for a checkout probe, a valid partner key are required.");

  const steps = ["Profile"];
  pass("Profile");
  if (item === undefined) return steps;
  if (
    !key ||
    !item ||
    item.length > 160 ||
    !Number.isSafeInteger(amount) ||
    !amount ||
    amount < 1 ||
    !currency ||
    !/^[A-Z]{3}$/.test(currency)
  ) {
    throw new Error("A checkout probe requires item, positive amount in minor units, currency and partner key.");
  }
  const expected = { seller, amount, currency };
  const profileUrl = new URL("/.well-known/ucp", probe.profileOrigin ?? "https://xvois.com");
  if (profileUrl.protocol !== "https:" || profileUrl.username || profileUrl.password) {
    throw new Error("The XVOIS platform profile must use an HTTPS origin.");
  }
  const headers = { partner: endpoint, profile: profileUrl.href, network };
  const create = { ...headers, idempotencyKey: randomUUID(), body: { line_items: [{ item: { id: item }, quantity: 1 }] } };
  async function check(label: string, call: ReturnType<typeof sellerCheckoutRequest>, id?: string, status = "review") {
    const response = await call;
    const state = [200, 201].includes(response.status) ? readSellerCheckout(json(response.text()), { ...expected, id }) : undefined;
    if (!state || state.status !== status) throw new Error(`${label} did not return the expected session, total and status.`);
    steps.push(label);
    pass(label);
    return state;
  }
  const opened = await check("Open checkout", sellerCheckoutRequest(create));
  const session = { ...headers, id: opened.id, idempotencyKey: randomUUID() };
  let failure: unknown;
  try {
    await check("Retry reused checkout", sellerCheckoutRequest(create), opened.id);
    await check("Read checkout", sellerCheckoutRequest(session), opened.id);
  } catch (error) {
    failure = error;
  }
  await check("Cancel checkout", sellerCheckoutRequest({ ...session, method: "POST", cancel: true }), opened.id, "closed");
  if (failure) throw failure;
  return steps;
}
