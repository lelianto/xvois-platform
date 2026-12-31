import type { Metadata } from "next";
import { GuidePage, GuideSection } from "@/components/guide-page";
import { buttonVariants, LINE_LINK, TEXT_LINK } from "@/components/ui/button";
import { CopyField } from "@/components/ui/copy-field";
import { MCP_SERVERS } from "@/lib/server/mcp-http";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { sharePage } from "@/lib/server/share";
import { BUYER_SETUP, SUPPORT_MAILTO } from "@/lib/site-nav";

const buyerSetupDescription = "Connect an AI assistant you run to find sellers, verify quotes and request checkout approval.";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("buyer-setup", { title: "Full buyer setup", description: buyerSetupDescription, path: BUYER_SETUP.href });

export default function BuyerSetupPage() {
  const mcp = new URL(MCP_SERVERS.sellers.path, publicUrlFromEnv()).href;
  return (
    <GuidePage
      title={BUYER_SETUP.label}
      lead={buyerSetupDescription}
      contents={[
        ["connect", "Connect an assistant"],
        ["request-access", "Checkout access"],
        ["checkout", "Buyer approval"],
      ]}
      summary={
        <>
          <p>
            <a className={TEXT_LINK} href="/vois">
              Open Vois
            </a>{" "}
            to shop directly, or connect an assistant you already use.
          </p>
          <ol className="list-decimal space-y-2 pl-6">
            <li>Add the MCP server in your assistant to find offers and request quotes.</li>
            <li>If your agent needs checkout, request access for the sellers you want to use.</li>
            <li>Send the buyer an approval link. They approve in XVOIS and pay the seller.</li>
          </ol>
        </>
      }
    >
      <GuideSection id="connect" title="1. Connect the assistant you use">
        <div className="space-y-3 text-muted">
          <p>
            In your assistant’s settings, find <strong>MCP servers</strong> or <strong>Connectors</strong>. Add this URL as a remote MCP
            server. Public seller tools work without an XVOIS account or API key.
          </p>
          <CopyField label="XVOIS MCP server URL" value={mcp} />
          <p>
            Ask your assistant to find a seller, list offers, or request a signed quote. For example, “Find an email service and show me an
            offer within Rp400,000 per month.”
          </p>
          <a href="/developers#find" className={LINE_LINK}>
            Use A2A instead of MCP
          </a>
        </div>
      </GuideSection>

      <GuideSection id="request-access" title="2. Request checkout access">
        <div className="space-y-3 text-muted">
          <p>
            For checkout through your own agent, XVOIS registers it for specific sellers that offer connected checkout. Email us with the
            name of your agent or organization and the seller domains you want to use.
          </p>
          <p>Keep the checkout credential on your agent’s server. The buyer signs in separately when they open the approval link.</p>
          <a className={buttonVariants({ variant: "secondary" })} href={`${SUPPORT_MAILTO}?subject=Buyer%20Agent%20checkout%20access`}>
            Request checkout access
          </a>
        </div>
      </GuideSection>

      <GuideSection id="checkout" title="3. Send the buyer an approval link">
        <div className="space-y-3 text-muted">
          <ol className="list-decimal space-y-2 pl-6">
            <li>Your agent gets a signed quote and requests an approval link from XVOIS.</li>
            <li>The buyer signs in to XVOIS, reviews the quote, and approves it. They then pay on the seller’s site.</li>
            <li>Your agent checks the same approval for the seller’s order ID once XVOIS confirms completion.</li>
          </ol>
          <details className="rounded-panel border p-4">
            <summary className="cursor-pointer font-semibold">A2A request details</summary>
            <div className="mt-3 space-y-3">
              <p>
                Use the{" "}
                <a className={TEXT_LINK} href="/.well-known/agent-card.json">
                  XVOIS Agent Card
                </a>{" "}
                to find the platform endpoint. Send A2A <code>SendMessage</code> with your bearer credential and one of these actions in the
                message data.
              </p>
              <ul className="list-disc space-y-2 pl-6">
                <li>
                  <code>prepare_checkout</code> takes the <code>seller</code> domain and signed <code>quote</code> object. Return the{" "}
                  <code>approvalUrl</code> to the buyer. Reuse the same message ID if you retry that quote.
                </li>
                <li>
                  <code>get_checkout_status</code> takes the same <code>seller</code> and returned <code>approvalId</code>. Look for a
                  verified status and <code>orderId</code> before reporting completion.
                </li>
              </ul>
            </div>
          </details>
        </div>
      </GuideSection>
    </GuidePage>
  );
}
