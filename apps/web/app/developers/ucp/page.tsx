import type { Metadata } from "next";
import { GuidePage, GuideSection } from "@/components/guide-page";
import { LINE_LINK, TEXT_LINK } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { sharePage } from "@/lib/server/share";
import { SELLER_SETUP, SUPPORT_EMAIL, SUPPORT_MAILTO, UCP_GUIDE } from "@/lib/site-nav";
import { UCP_VERSION } from "@/lib/ucp-checkout";
import { ucpDiscoveryExample, ucpProfileCheck } from "../ucp-example";

const page = {
  title: "Connect a seller checkout with UCP",
  description: "Publish your UCP profile, connect a signed offer to your checkout, and verify the payment and order flow in staging.",
  path: UCP_GUIDE.href,
};
const checkoutSpec = "https://ucp.dev/specification/shopping/checkout/";
export const generateMetadata = (): Promise<Metadata> => sharePage("ucp", page);

const sections = [
  ["before-you-start", "Prerequisites"],
  ["profile", "Publish your profile"],
  ["operations", "Implement checkout"],
  ["connect", "Register the integration"],
  ["validate", "Validate in staging"],
  ["troubleshoot", "Troubleshoot"],
] as const;

export default function UcpGuidePage() {
  return (
    <GuidePage
      title={page.title}
      lead="Use this guide after publishing a seller offer that can issue a signed quote. Your site stays responsible for payment and order confirmation."
      back={SELLER_SETUP}
      contents={sections}
      summary={
        <ol className="list-decimal space-y-2 pl-6">
          <li>Publish your checkout profile and implement session creation, status, and cancellation.</li>
          <li>Register the seller offer and match it to the right item in your billing system.</li>
          <li>Test payment in staging and check that the original session returns the same total and the confirmed order.</li>
        </ol>
      }
    >
      <GuideSection id="before-you-start" title="Before you start">
        <div className="space-y-3 text-muted">
          <p>
            Vois uses Universal Commerce Protocol (UCP) Checkout REST <code>{UCP_VERSION}</code> for its seller-hosted checkout pilot. Vois
            creates the session from a verified quote. Your site handles sign-in, review and payment. Vois reads the final order reference
            from your checkout API.
          </p>
          <ul className="list-disc space-y-2 pl-6">
            <li>Verify your seller domain on XVOIS and publish an approved offer that can produce a signed quote.</li>
            <li>Choose the corresponding product or price in your billing system and set up your payment provider’s sandbox.</li>
            <li>
              Replace the bracketed values in the examples. <code>[the-website-url]</code> is the seller’s HTTPS origin with no trailing
              slash. <code>[seller-domain]</code> is its lowercase hostname without the scheme or path.
            </li>
          </ul>
        </div>
      </GuideSection>

      <GuideSection id="profile" title="Publish your UCP profile">
        <div className="space-y-3 text-muted">
          <p>
            Serve public JSON at <code>[the-website-url]/.well-known/ucp</code>. Advertise your REST service and Checkout capability with
            the supported version. Keep the endpoint on your seller’s HTTPS origin. Use your actual UCP base path, without
            <code> /checkout-sessions</code> at the end.
          </p>
          <CodeBlock full>{ucpDiscoveryExample}</CodeBlock>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <a href="/.well-known/ucp" className={LINE_LINK}>
              XVOIS platform profile
            </a>
            <a href={`${checkoutSpec}rest/#discovery`} className={LINE_LINK}>
              UCP REST discovery
            </a>
          </div>
        </div>
      </GuideSection>

      <GuideSection id="operations" title="Implement the checkout lifecycle">
        <div className="space-y-6 text-muted">
          <div className="space-y-3">
            <h3 className="font-semibold text-ink">Protect the seller operations</h3>
            <p>
              Require <code>Authorization: Bearer [partner-key]</code> on checkout operations. XVOIS also sends <code>UCP-Agent</code> with
              its public profile URL, a <code>Request-Id</code> for tracing and an <code>Idempotency-Key</code> for retries. Use opaque
              session IDs and restrict each checkout to the partner that created it. Keep the partner key in server-side secret storage.
            </p>
            <CodeBlock full>{`POST [ucp-base-url]/checkout-sessions
GET  [ucp-base-url]/checkout-sessions/[checkout-id]
POST [ucp-base-url]/checkout-sessions/[checkout-id]/cancel`}</CodeBlock>
          </div>
          <div className="space-y-3">
            <h3 className="font-semibold text-ink">Create the session from a verified quote</h3>
            <p>
              Map <code>line_items[0].item.id</code> and its quantity to your billing product. Calculate the total on your server. XVOIS may
              send a percent-encoded <code>X-XVOIS-Quote-Id</code> for reconciliation. The currency and single <code>totals</code> entry
              with <code>type: "total"</code> must match the signed quote after unit conversion. UCP uses integer minor units. For IDR,
              XVOIS quote amounts are in whole rupiah, so multiply by 100 for UCP.
            </p>
            <CodeBlock full>{`{
  "line_items": [{ "item": { "id": "[item-id]" }, "quantity": [quantity] }]
}`}</CodeBlock>
            <p>
              Replace <code>[quantity]</code> with an integer before sending. Return the same checkout for the same key and request. Return
              HTTP 409 if the request changes under that key. A retry after a payment timeout should look up the existing provider reference
              before starting another payment.
            </p>
          </div>
          <div className="space-y-3">
            <h3 className="font-semibold text-ink">Hand payment to the buyer</h3>
            <p>
              Return <code>requires_escalation</code>, a message requesting buyer input or review, and a session-specific{" "}
              <code>continue_url</code> on the seller’s HTTPS origin. Preserve the session through login and workspace selection. Check
              billing permissions and show the item, currency, total, and any recurring terms before payment. Obtain a new quote if the
              amount needs to change.
            </p>
            <p>These are the handoff fields XVOIS checks. Your full response also needs the fields in the checkout schema.</p>
            <CodeBlock full>{`{
  "ucp": { "version": "${UCP_VERSION}" },
  "id": "[checkout-id]",
  "status": "requires_escalation",
  "currency": "[currency]",
  "totals": [{ "type": "total", "amount": [amount-minor] }],
  "continue_url": "[the-website-url]/[checkout-path]/[checkout-id]"
}`}</CodeBlock>
          </div>
          <div className="space-y-3">
            <h3 className="font-semibold text-ink">Report the order status</h3>
            <p>
              Keep the same session ID, currency and total on every read. Return <code>complete_in_progress</code> while the payment is
              pending. Verify the payment with your provider, reconcile it against the original checkout and fulfill the order once. Then
              return <code>completed</code> with <code>order.id</code> so Vois can show the confirmed order. Return <code>canceled</code>{" "}
              when the session closes without an order. Keep payment credentials and payment collection on your own site or hosted provider
              page.
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              <a href={`${checkoutSpec}rest/`} className={LINE_LINK}>
                REST operations and payloads
              </a>
              <a href={checkoutSpec} className={LINE_LINK}>
                Checkout schema and status lifecycle
              </a>
            </div>
          </div>
        </div>
      </GuideSection>

      <GuideSection id="connect" title="Register the seller integration">
        <div className="space-y-3 text-muted">
          <p>
            If XVOIS hosts your integration, send support the seller domain, UCP base URL, approved offer ID, and the product, currency, and
            total for your test order. Agree on a secure way to exchange the partner key. Use separate keys for staging and production.
          </p>
          <a href={SUPPORT_MAILTO} className={LINE_LINK}>
            Contact {SUPPORT_EMAIL}
          </a>
          <details className="space-y-3 rounded-panel border p-4">
            <summary className="cursor-pointer font-semibold text-ink">Configure self-hosted XVOIS</summary>
            <p>
              For self-hosted XVOIS, store the mapping in the server’s <code>XVOIS_UCP_PARTNERS</code> secret.
            </p>
            <CodeBlock full>{`{
  "[seller-domain]": {
    "endpoint": "[ucp-base-url]",
    "key": "[server-only-partner-key]",
    "offer": "[approved-offer-id]",
    "item": "[item-id]"
  }
}`}</CodeBlock>
            <p>
              A fixed <code>item</code> selects a seller SKU. If it is omitted, XVOIS uses the offer ID and sends the quoted quantity. For
              variable-value products, put <code>{"{amountMinor}"}</code> in the item template to substitute the signed total in minor units
              and send quantity one. Existing IDR mappings can use <code>{"{amountIdr}"}</code> for whole rupiah.
            </p>
            <p>
              In staging, tag the mapping with <code>"sandbox": true</code> and enable <code>XVOIS_UCP_ALLOW_SANDBOX=true</code> in the
              isolated instance. Set <code>XVOIS_UCP_PROFILE_ORIGIN</code> to that instance’s HTTPS origin if it differs from the default.
              On Cloud Run, pass the Secret Manager secret name as <code>XVOIS_UCP_PARTNERS_SECRET</code> to the deployment script.
            </p>
          </details>
        </div>
      </GuideSection>

      <GuideSection id="validate" title="Validate the integration in staging">
        <div className="space-y-3 text-muted">
          <details className="space-y-3 rounded-panel border p-4">
            <summary className="cursor-pointer font-semibold text-ink">Run the API validator</summary>
            <p>Run these commands from the XVOIS repository. The first command only reads the public UCP profile.</p>
            <CodeBlock full>{ucpProfileCheck}</CodeBlock>
            <p>
              Set <code>XVOIS_UCP_VALIDATION_KEY</code> in your local environment using the staging partner key. Then provide a staging
              item, ISO currency code and expected total in minor units.
            </p>
            <CodeBlock full>
              {'npm run xvois:ucp:check -- --seller "[seller-domain]" --item "[item-id]" --currency "[currency]" --amount "[amount-minor]"'}
            </CodeBlock>
            <p>
              The probe creates, retries, reads and cancels an unpaid checkout directly on the merchant API. It uses the staging partner
              key. These checks do not verify a signed quote or read a JWKS.
            </p>
          </details>
          <p>
            To test a purchase in Vois, publish an approved staging offer, register its checkout item with XVOIS, and make its quote
            verification key available. Use the{" "}
            <a href={`${SELLER_SETUP.href}#quote-key`} className={TEXT_LINK}>
              seller’s JWKS or active XVOIS delegation
            </a>
            .
          </p>
          <ol className="list-decimal space-y-2 pl-6">
            <li>Verify the staging quote in Vois. Open the handoff while signed out and return to the same session after signing in.</li>
            <li>Check the item, amount, currency and billing permission. Complete payment using your provider’s sandbox.</li>
            <li>
              Check that duplicate provider notifications do not fulfill the order twice. Confirm the seller returns the original checkout
              ID and the order ID, and that Vois shows the confirmed order.
            </li>
            <li>Repeat with an abandoned or canceled payment to verify the seller and Vois show the correct final state.</li>
          </ol>
        </div>
      </GuideSection>

      <GuideSection id="troubleshoot" title="Troubleshoot common failures">
        <dl className="space-y-3 text-muted">
          <div>
            <dt className="font-semibold text-ink">Discovery fails</dt>
            <dd>Check HTTP 200, JSON, the supported version and a same-origin HTTPS endpoint.</dd>
          </div>
          <div>
            <dt className="font-semibold text-ink">The handoff is unavailable</dt>
            <dd>
              Check the offer and SKU mapping, minor units, currency and checkout URL. Compare the seller total with the signed quote.
            </dd>
          </div>
          <div>
            <dt className="font-semibold text-ink">Payment still shows as pending</dt>
            <dd>
              Check provider confirmation, webhook processing and the original session’s response. A completed checkout needs an order ID.
            </dd>
          </div>
        </dl>
        <p className="mt-4 text-muted">
          For help, send{" "}
          <a href={SUPPORT_MAILTO} className={TEXT_LINK}>
            {SUPPORT_EMAIL}
          </a>{" "}
          the stage that failed and its <code>Request-Id</code>. Keep partner keys and payment details out of support messages.
        </p>
      </GuideSection>
    </GuidePage>
  );
}
