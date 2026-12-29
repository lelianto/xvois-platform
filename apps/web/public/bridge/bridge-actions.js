const inputSchema = {
  type: "object",
  required: ["seller", "offerId"],
  additionalProperties: false,
  properties: {
    seller: { type: "string", minLength: 1, maxLength: 253 },
    offerId: { type: "string", minLength: 1, maxLength: 200 },
    quantity: { type: "integer", minimum: 1, maximum: 1_000_000 },
  },
};

export const quoteAction = {
  name: "request_quote",
  description: "Get a signed quote for a published seller offer. Does not agree to a price, place an order, or charge the buyer.",
  effect: "read",
  availability: "bridge",
  inputSchema,
  slyData: { reads: [], writes: [] },
};

export async function requestQuote(args) {
  if (
    !args ||
    Object.getPrototypeOf(args) !== Object.prototype ||
    Object.keys(args).some((name) => !Object.hasOwn(inputSchema.properties, name)) ||
    typeof args.seller !== "string" || !args.seller.trim() || args.seller.length > 253 ||
    typeof args.offerId !== "string" || !args.offerId.trim() || args.offerId.length > 200 ||
    (args.quantity !== undefined && (!Number.isSafeInteger(args.quantity) || args.quantity < 1 || args.quantity > 1_000_000))
  ) {
    throw new Error("Provide a seller domain, offer ID, and optional quantity.");
  }
  const response = await fetch("/api/quotes", {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seller: args.seller, offerId: args.offerId, request: { quantity: args.quantity ?? 1 } }),
  });
  if (!response.ok) throw new Error("This offer could not be quoted.");
  return response.json();
}
