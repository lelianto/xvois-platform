import { expect, it, vi } from "vitest";
import { validateUcpSeller } from "../../lib/server/ucp-seller-validation";
import { CHECKOUT_CAPABILITY, UCP_VERSION } from "../../lib/ucp-checkout";

const seller = "mail.example";
const root = `https://${seller}`;
const endpoint = `${root}/api/ucp`;
const checkout = {
  ucp: { version: UCP_VERSION },
  id: "checkout-for-test",
  currency: "IDR",
  status: "requires_escalation",
  continue_url: `${root}/checkout/checkout-for-test`,
  totals: [{ type: "total", amount: 9_900_000 }],
};
const profile = (base = endpoint) => ({
  ucp: {
    version: UCP_VERSION,
    services: { "dev.ucp.shopping": [{ transport: "rest", version: UCP_VERSION, endpoint: base }] },
    capabilities: { [CHECKOUT_CAPABILITY]: [{ version: UCP_VERSION }] },
  },
});
const input = { seller, item: "credit-top-up:99000", currency: "IDR", amount: 9_900_000, key: "x".repeat(32) };

it("discovers, retries, reads and cancels a single unpaid checkout without completing payment", async () => {
  const fetchImpl = vi.fn(async (url: string) => ({
    url,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    text: async () =>
      JSON.stringify(
        url.endsWith("/.well-known/ucp") ? profile() : url.endsWith("/cancel") ? { ...checkout, status: "canceled" } : checkout,
      ),
  }));
  const checks = await validateUcpSeller(input, { fetchImpl, resolver: async () => ["93.184.215.14"] });
  expect(checks).toEqual(["Profile", "Open checkout", "Retry reused checkout", "Read checkout", "Cancel checkout"]);
  expect(fetchImpl).toHaveBeenCalledTimes(5);
  expect(fetchImpl).not.toHaveBeenCalledWith(expect.stringContaining("/complete"), expect.anything());
});

it("rejects a discovery endpoint on a different origin before sending the partner key", async () => {
  const fetchImpl = vi.fn(async (url: string) => ({
    url,
    status: 200,
    headers: new Headers(),
    text: async () => JSON.stringify(profile("https://elsewhere.example/api")),
  }));
  await expect(validateUcpSeller(input, { fetchImpl, resolver: async () => ["93.184.215.14"] })).rejects.toThrow("same-origin");
  expect(fetchImpl).toHaveBeenCalledOnce();
  expect(fetchImpl).toHaveBeenCalledWith(
    expect.stringContaining("/.well-known/ucp"),
    expect.objectContaining({ headers: expect.not.objectContaining({ authorization: expect.anything() }) }),
  );
});
