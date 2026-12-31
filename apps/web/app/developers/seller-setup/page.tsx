import { DNS_VERIFICATION_LABEL, DNS_VERIFICATION_PREFIX, DOMAIN_VERIFICATION_PATH, DOMAIN_VERIFICATION_PREFIX } from "@xvois/trust";
import type { Metadata } from "next";
import { GuidePage, GuideSection } from "@/components/guide-page";
import { LINE_LINK, TEXT_LINK } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { quoteJwks, SELLER_JWKS_PATH } from "@/lib/quote-jwks";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { sharePage } from "@/lib/server/share";
import { MEMBER_NAV, SELLER_SETUP, START_NAV, UCP_GUIDE } from "@/lib/site-nav";

const page = {
  title: "Full seller setup",
  description:
    "Verify your website, publish an Agent Card, make signed quotes verifiable, and connect checkout so buyers can complete an order.",
  path: SELLER_SETUP.href,
};

export const generateMetadata = (): Promise<Metadata> => sharePage("seller-setup", page);

const index = [
  ["domain", "Verify the domain"],
  ["offers", "Publish the agent"],
  ["agent-card", "Agent Card"],
  ["quote-key", "Quote verification"],
  ["checkout", "UCP checkout"],
  ["verify", "Verify the setup"],
  ["files", "Seller discovery files"],
] as const;

const agentCard = JSON.stringify(
  {
    name: "[seller-name]",
    description: "[what-the-agent-can-do]",
    version: "[agent-version]",
    supportedInterfaces: [{ url: "[a2a-endpoint]", protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      { id: "search_offers", name: "Find offers", description: "Search approved offers from the seller.", tags: ["offers"] },
      { id: "request_quote", name: "Request a quote", description: "Request a signed quote for an eligible offer.", tags: ["quote"] },
    ],
  },
  null,
  2,
);

const quoteKeys = JSON.stringify(quoteJwks("[quote-key-id]", "[32-byte-public-key-base64url]"), null, 2);

export default function SellerSetupPage() {
  const site = publicUrlFromEnv();
  return (
    <GuidePage
      title={page.title}
      lead="Publish an agent for your business and control the offers it shares with buyers."
      contents={index}
      summary={
        <>
          <ol className="list-decimal space-y-2 pl-6">
            <li>Add your website in XVOIS and verify that you control the domain.</li>
            <li>Review the prices and terms, then publish your Seller Agent.</li>
            <li>
              Request a quote to check what buyers see. If you want Vois to send customers to your own checkout, connect it after
              publishing.
            </li>
          </ol>
          <a href={START_NAV.href} className={LINE_LINK}>
            {START_NAV.label}
          </a>
        </>
      }
    >
      <GuideSection id="domain" title="Verify the seller domain">
        <div className="space-y-3 text-muted">
          <p>
            Add your website in XVOIS to get a verification token. If you select the file method, serve this line as plain text at{" "}
            <code>[the-website-url]{DOMAIN_VERIFICATION_PATH}</code>.
          </p>
          <CodeBlock full>{`${DOMAIN_VERIFICATION_PREFIX}[verification-token]`}</CodeBlock>
          <p>
            Alternatively, follow the dashboard instructions to add a DNS TXT entry at <code>{DNS_VERIFICATION_LABEL}.[seller-domain]</code>{" "}
            with value <code>{DNS_VERIFICATION_PREFIX}[verification-token]</code>, or add the provided meta tag to your homepage. Keep the
            chosen proof in place for rechecks.
          </p>
          <a href={START_NAV.href} className={LINE_LINK}>
            {START_NAV.label}
          </a>
        </div>
      </GuideSection>

      <GuideSection id="offers" title="Approve offers and publish your agent">
        <div className="space-y-3 text-muted">
          <p>
            Review what XVOIS read from your public pages. In <strong>Prices</strong>, approve the offers and check the currency, billing
            unit, tax, fees, and purchase destination. Publish the agent and confirm it appears in the{" "}
            <a href="/agents" className={TEXT_LINK}>
              seller directory
            </a>
            .
          </p>
          <p>
            From your published agent’s controls, get its Agent Card, A2A endpoint, and public key file. An XVOIS-hosted agent uses the
            published seller endpoints shown below.
          </p>
          <CodeBlock full>{`${site}/agents/[seller-domain]/agent-card.json
${site}/agents/[seller-domain]/a2a
${site}/agents/[seller-domain]/keys.json`}</CodeBlock>
          <a href={MEMBER_NAV.href} className={LINE_LINK}>
            {MEMBER_NAV.label}
          </a>
        </div>
      </GuideSection>

      <GuideSection id="agent-card" title="Publish the A2A Agent Card">
        <div className="space-y-3 text-muted">
          <p>
            Download the Agent Card for your published agent and serve it at <code>[the-website-url]/.well-known/agent-card.json</code>.
            Keep the endpoint in <code>supportedInterfaces</code> unchanged if XVOIS hosts the agent. The endpoint must respond to A2A
            JSON-RPC. The card lists the skills the running endpoint supports. Use <strong>Check published Agent Card</strong> in the
            dashboard to verify your file.
          </p>
          <p>This example shows a card for an endpoint that supports offer search and signed quotes.</p>
          <CodeBlock full>{agentCard}</CodeBlock>
          <a href="/developers#find" className={LINE_LINK}>
            Try the A2A discovery and quote requests
          </a>
        </div>
      </GuideSection>

      <GuideSection id="quote-key" title="Make signed quotes verifiable">
        <div className="space-y-3 text-muted">
          <p>
            If you host the key, publish a public JSON Web Key Set (JWKS) at <code>[the-website-url]{SELLER_JWKS_PATH}</code> with CORS that
            allows the XVOIS origin. Match the quote’s signing key ID to the JWK’s <code>kid</code>. Keep the private signing key on the
            signing server.
          </p>
          <CodeBlock full>{quoteKeys}</CodeBlock>
          <p>
            Use the exact hostname named in the quote, including the staging subdomain when testing. When moving an existing Ed25519 key to
            JWKS, put the same signing key ID in <code>kid</code> and the same base64url public key in <code>x</code>. Allow the browser
            origin running the test in CORS.
          </p>
          <p>
            If you choose <strong>Let XVOIS publish my quote verification key</strong> in the dashboard, XVOIS serves the delegated key at
            the seller’s <code>/jwks.json</code> URL on XVOIS. Request a signed quote and check that Vois verifies it using the source you
            chose.
          </p>
          <a href="/developers#verify" className={LINE_LINK}>
            Read the quote verification guide
          </a>
        </div>
      </GuideSection>

      <GuideSection id="checkout" title="Connect checkout when you’re ready">
        <div className="space-y-3 text-muted">
          <p>
            You can publish your Seller Agent and answer questions about offers before connecting checkout. Connect UCP when you’re ready
            for Vois to open your payment page and read the order result from your site.
          </p>
          <a href={UCP_GUIDE.href} className={LINE_LINK}>
            {UCP_GUIDE.label}
          </a>
        </div>
      </GuideSection>

      <GuideSection id="verify" title="Verify your published agent">
        <div className="space-y-3 text-muted">
          <ol className="list-decimal space-y-2 pl-6">
            <li>Find your published agent in the seller directory and check that it returns the offers you approved.</li>
            <li>Request a signed quote and verify the seller domain, offer, signature and expiry against the published key.</li>
          </ol>
        </div>
      </GuideSection>
      <GuideSection id="files" title="Files on the seller website">
        <div className="space-y-3 text-muted">
          <p>
            In the examples, <code>[the-website-url]</code> is your seller website’s HTTPS origin without a trailing slash.{" "}
            <code>[seller-domain]</code> is the seller hostname without the scheme or path. Replace bracketed values with your own.
          </p>
          <dl className="grid gap-3">
            <div>
              <dt>
                <a className={TEXT_LINK} href="#domain">
                  <code>{DOMAIN_VERIFICATION_PATH}</code>
                </a>
              </dt>
              <dd>Use this file if you choose file-based domain verification.</dd>
            </div>
            <div>
              <dt>
                <a className={TEXT_LINK} href="#agent-card">
                  <code>/.well-known/agent-card.json</code>
                </a>
              </dt>
              <dd>Publish it when you want other agents to discover your A2A service from your domain.</dd>
            </div>
            <div>
              <dt>
                <a className={TEXT_LINK} href="#quote-key">
                  <code>{SELLER_JWKS_PATH}</code>
                </a>
              </dt>
              <dd>Publish it when your website hosts the public key used to verify your quotes.</dd>
            </div>
            <div>
              <dt>
                <a className={TEXT_LINK} href="#checkout">
                  <code>/.well-known/ucp</code>
                </a>
              </dt>
              <dd>Required when your seller website provides UCP Checkout REST.</dd>
            </div>
          </dl>
          <p>
            Serve the discovery files over HTTPS with HTTP 200. Use <code>application/json</code> for the JSON documents.
          </p>
        </div>
      </GuideSection>
    </GuidePage>
  );
}
