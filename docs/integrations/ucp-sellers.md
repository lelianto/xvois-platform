# Connect a seller checkout to XVOIS

XVOIS uses UCP Checkout REST `2026-08-25` for its seller-hosted checkout pilot. Join the seller directory and publish an approved offer that supports signed quotes. The agent can then create a checkout from a verified quote, open your site for payment and read the result back into Vois.

## Implement the seller endpoints

1. Publish `/.well-known/ucp` over HTTPS. Advertise the `dev.ucp.shopping` REST service and the `dev.ucp.shopping.checkout` capability with their pinned schemas. Keep the endpoint on your seller domain. [UCP REST discovery](https://ucp.dev/specification/shopping/checkout/rest/#discovery)
2. Implement `POST /checkout-sessions` and `GET /checkout-sessions/{id}` under the advertised base URL. XVOIS authenticates with a partner bearer key. Requests carry `UCP-Agent`, `Request-Id` and `Idempotency-Key`. Require a partner key for operations, use opaque, unpredictable checkout IDs and scope checkout reads to the partner that created the session. Discovery stays public.
3. Map `line_items[0].item.id` to a product or configurable item in your billing system. Price it on the seller server and return the session ID, currency, single `total` entry, line items and any expiry. Use UCP minor units. For example, Rp99,000 is `9900000` in UCP, while an IDR quote in XVOIS uses `99000`. [UCP Checkout schema](https://ucp.dev/specification/shopping/checkout/#capability-schema-definition)
4. Return `requires_escalation` with the required buyer message and a session-specific `continue_url` on your HTTPS origin. Keep the session through login and onboarding. Show the user what they will buy and what they will pay before starting provider checkout. If a quote needs to be repriced, stop the handoff and obtain a new quote. [UCP handoff](https://ucp.dev/specification/shopping/checkout/#continue-url)
5. On a retry with the same idempotency key and request, reuse the checkout. Return a conflict if the same key is used for a different purchase. Use one provider payment reference per seller checkout. Implement cancellation for unopened checkouts so the onboarding validator can clean up. [UCP REST idempotency](https://ucp.dev/specification/shopping/checkout/rest/#specific-header-requirements)
6. Reconcile payment and delivery in your billing system. This pilot reports `complete_in_progress` while payment is pending and `completed` with `order.id` after seller confirmation. Preserve the same checkout ID and total. Publish `canceled` when the session no longer allows payment. Use the UCP lifecycle and operation rules when adding capabilities beyond the seller-hosted pilot. [UCP Checkout lifecycle](https://ucp.dev/specification/shopping/checkout/#checkout-status)

XVOIS sends an optional percent-encoded `X-XVOIS-Quote-Id` during creation. You can store it as a reconciliation reference. The checkout total still comes from your billing system and must match the quote before Vois opens the handoff.

## Register with XVOIS

Connect your approved offer ID to your checkout item ID. Store the key on both servers and agree on a staging test item and amount. Use a separate key for production.

```json
{
  "merchant.example": {
    "endpoint": "https://merchant.example/api/ucp",
    "key": "<server-only partner key>",
    "offer": "<approved XVOIS offer ID>",
    "item": "credit-top-up:{amountMinor}"
  }
}
```

Set this JSON as `XVOIS_UCP_PARTNERS` on XVOIS. A fixed `item` maps to a seller SKU. If it is omitted, XVOIS uses `offer` as the SKU and sends the quoted quantity. For a variable-value purchase, `{amountMinor}` inserts the signed total in ISO minor units and sends one item. Existing mappings can still use `{amountIdr}` for whole rupiah. Set `XVOIS_UCP_PROFILE_ORIGIN` when onboarding from an XVOIS domain other than `https://xvois.com`.

Mark each sandbox entry with `"sandbox": true`. Enable it only in the isolated XVOIS environment with `XVOIS_UCP_ALLOW_SANDBOX=true` and its own partner credentials. The seller checkout validator runs independently of the buyer configuration.

For Cloud Run, store the partner JSON in Secret Manager and grant the runtime service account access. Pass the secret name as `XVOIS_UCP_PARTNERS_SECRET` to `scripts/deploy-web.sh`. The script mounts it as `XVOIS_UCP_PARTNERS`. Leave the secret name unset to deploy with the pilot disabled. Use `XVOIS_UCP_PROFILE_ORIGIN` and `XVOIS_UCP_ALLOW_SANDBOX=true` for an isolated staging deployment when needed.

## Run the XVOIS validator

Run from the XVOIS repository. Profile-only mode requires just the public domain.

```bash
npm run xvois:ucp:check -- --seller merchant.example
```

Set `XVOIS_UCP_VALIDATION_KEY` in the terminal environment to probe a staging checkout.

```bash
npm run xvois:ucp:check -- --seller merchant.example --item credit-top-up:99000 --currency IDR --amount 9900000
```

The probe creates an unpaid session, retries with the same idempotency key, checks the expected currency, amount and seller URL, reads the session and cancels it. It uses the seller's staging partner key and does not read a quote JWKS. A passing run checks seller API behavior. The sandbox purchase test from Vois also needs an approved offer with a verifiable quote.

## Verify payment in a browser before enabling the seller

Register the checkout item for the approved offer in the XVOIS staging instance. Publish the Ed25519 quote key as `/.well-known/jwks.json` on the exact staging seller hostname with CORS for the test XVOIS origin, or enable XVOIS key delegation for that seller. Check that Vois verifies the quote before opening the payment flow.

1. Open `continue_url` while signed out. Sign in and verify that the browser returns to the same checkout with the quoted item and total. Confirm the checkout requires a buyer with billing permission.
2. Submit payment from the seller page in the deployed staging environment. Confirm the seller can create the payment with its provider from that environment and open the provider’s hosted checkout. If your HTML form posts to your own domain and the payment endpoint checks `Origin`, ensure the page’s referrer policy preserves the origin for same-origin submissions. A `same-origin` policy also keeps the checkout URL from being sent to the provider as a referrer.
3. Complete the payment using the provider’s sandbox. Verify that the seller confirms the payment, fulfills it exactly once, and returns `completed` with the order reference on the original UCP checkout. Verify the final status in Vois.

## Verify transaction attribution

Sign in to XVOIS and select **Authorize checkout** in Vois. XVOIS records the account's approval of the quote and total, then links the seller's checkout session. Payment and billing authorization take place on the seller's site. Once the seller confirms completion with an order reference for the same checkout and total, the Vois status response includes an attribution ID. Refreshing or repeating the status check returns the same ID. Guest checkout and checkouts created before this change can still display seller status.

Run `npm run xvois:commerce:count -- --from 2026-12-01 --until 2027-01-01` with the deployment's persistent store configuration and read access to its transaction records. The report counts one production order per seller and seller order ID within the UTC date range. The start is inclusive and the end is exclusive. Sandbox completions are kept for pilot verification and excluded from the count.

Run `npm run xvois:commerce:reconcile` with the deployment's store and UCP partner configuration to check open sessions after buyers leave Vois. It reads checkout status from the seller and updates the attribution record. It does not start checkout or payment. Pending and temporarily unavailable sessions remain eligible for the next run.

The authenticated daily job also checks up to eight open sessions per invocation and saves its position. Continue using the operator command for an immediate full scan.

For agent registration and buyer approval requests, see the [Buyer Agent integration guide](buyer-agents.md).
