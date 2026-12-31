# Connect a Buyer Agent to XVOIS

XVOIS connects a buying assistant operated by the buyer or their team to offers from businesses. The assistant can search offers and request a signed quote. The buyer reviews the quote and approves any checkout. The seller takes payment and reports the resulting order. For buyers who want to shop directly, Vois is the shopping assistant provided by XVOIS.

## Find offers

Add `https://xvois.com/mcp/sellers` as a remote MCP server in your assistant. Public tools work without a key. For A2A, use the seller's [Agent Card](https://xvois.com/agents) and follow the [buyer API guide](https://xvois.com/developers).

## Request checkout access

Email `support@xvois.com` with the agent or organization name and the production seller domains you want to use. Checkout requires a connected UCP offer and a registered Buyer Agent. Keep the bearer credential on the agent's server.

For XVOIS operators, register each Buyer Agent under a unique client ID in `XVOIS_BUYER_CHECKOUT_CLIENTS`. Set `tokenHash` to the SHA-256 hex digest of its high-entropy bearer token and `sellers` to the domains that approved the client. Include a seller in `independentSellers` only after confirming that the buyer and seller agents are operated by different organizations. Mount the registration as a secret using `XVOIS_BUYER_CHECKOUT_CLIENTS_SECRET` on Cloud Run.

## Hand off a checkout to the buyer

1. Get a valid signed quote for the seller and offer.
2. Call XVOIS `POST /a2a` with the registered bearer credential and send `prepare_checkout` with `seller` and the signed `quote` object in the message data. Reuse the message ID when retrying the same quote.
3. Send the buyer the returned `approvalUrl`. They sign in to XVOIS, review and authorize the quote, then pay on the seller's site.
4. Call `get_checkout_status` with the seller and returned `approvalId`. Report the seller's `orderId` after XVOIS verifies completion.

To measure independent Buyer Agent conversion, add `--followup-days 7` to the production [transaction count command](ucp-sellers.md#verify-transaction-attribution). The denominator counts authorized attempts whose window has elapsed. The numerator counts orders verified within that window.
