import type { Metadata } from "next";
import { GuidePage, GuideSection as Section } from "@/components/guide-page";
import { LINE_LINK, TEXT_LINK } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { SELLER_JWKS_PATH } from "@/lib/quote-jwks";
import { MCP_SERVERS } from "@/lib/server/mcp-http";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { sharePage } from "@/lib/server/share";
import { BUYER_SETUP, SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/site-nav";

export const runtime = "nodejs";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("developers", {
    title: "Buyer Agent API reference",
    description: "Connect the assistant you use to find sellers and verify quotes through MCP or A2A.",
    path: "/developers",
  });

const FILES = [
  { path: "/agent-manifest.json", name: "Agent manifest", detail: "Browser actions and tool declarations" },
  { path: "/openapi.json", name: "OpenAPI", detail: "The HTTP API for agents, with its fields and errors" },
  { path: "/llms.txt", name: "llms.txt", detail: "A short map of XVOIS for language models" },
  { path: "/llms-full.txt", name: "llms-full.txt", detail: "The same with the whole guide, in one file" },
  { path: "/.well-known/ai-catalog.json", name: "AI catalog", detail: "MCP servers, agents and skills in one list" },
  { path: "/.well-known/api-catalog", name: "API catalog", detail: "The APIs, in the format of RFC 9727" },
  { path: "/.well-known/agent-card.json", name: "Agent Card", detail: "XVOIS itself as an A2A agent" },
  { path: "/.well-known/ucp", name: "UCP profile", detail: "The checkout capability Vois uses with connected sellers" },
  { path: "/.well-known/agent-skills/index.json", name: "Agent skills", detail: "A skill that teaches an agent to get a price" },
] as const;

/** One request template. Replace the bracketed values before running it. */
const request = (address: string, part: { data: object } | { text: string }) =>
  `curl -X POST "${address}" \\
  -H "Content-Type: application/json" -H "A2A-Version: 1.0" \\
  -d '${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "SendMessage",
    params: { message: { messageId: "[message-id]", role: "ROLE_USER", parts: [part] } },
  }).replace('"[max-unit-price]"', "[max-unit-price]")}'`;

export default function DevelopersPage() {
  const site = publicUrlFromEnv();
  const agent = `${site}/agents/[seller-domain]`;
  const endpoint = "[a2a-endpoint]";
  const offerId = "[offer-id]";
  return (
    <GuidePage
      title="Buyer Agent API reference"
      lead="Use these requests to discover sellers, find offers, and verify signed quotes from your own assistant."
      back={BUYER_SETUP}
      contents={[
        ["mcp", "MCP endpoint"],
        ["find", "Discover sellers"],
        ["search", "Search offers"],
        ["availability", "Check availability"],
        ["quote", "Signed quotes"],
        ["verify", "Verify quotes"],
        ["buyer-checkout", "Checkout approval"],
        ["files", "Agent files"],
      ]}
      summary={
        <>
          <p>
            For an assistant that supports MCP, copy the server URL below. For A2A, find the seller in the directory, open its Agent Card,
            and send requests to the published endpoint.
          </p>
          <p>Discovery and quotes work without a key. Checkout requires a registered Buyer Agent and a connected seller.</p>
        </>
      }
    >
      <Section
        id="mcp"
        title="Connect the seller tools"
        description="Add this MCP endpoint to let your assistant discover sellers, read offers and request signed quotes where available."
      >
        <CodeBlock full>{`${site}${MCP_SERVERS.sellers.path}`}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          To search directly with the shopping assistant from XVOIS, open{" "}
          <a href="/vois" className={TEXT_LINK}>
            Vois
          </a>
          .
        </p>
      </Section>
      <Section
        id="find"
        title="1. Find a seller"
        description="Start from the XVOIS seller directory or from an Agent Card published on the seller’s own website."
      >
        <h3 className="font-semibold">Start from the XVOIS directory</h3>
        <p className="mb-3 max-w-measure text-muted">
          Request JSON to get the list of published agents. Follow the <code>card</code> URL returned for your seller, or replace{" "}
          <code>[seller-domain]</code> in the second command. An empty list means this XVOIS instance has no published sellers.
        </p>
        <CodeBlock full>{`curl -H "Accept: application/json" "${site}/agents"\ncurl "${agent}/agent-card.json"`}</CodeBlock>
        <a href="/agents" className={LINE_LINK}>
          Open the seller directory
        </a>
        <h3 className="mt-6 font-semibold">Start from the seller’s website</h3>
        <p className="max-w-measure text-muted">
          If the seller publishes its own card, read <code>[the-website-url]/.well-known/agent-card.json</code> using the seller’s HTTPS
          origin. The{" "}
          <a href="/.well-known/agent-card.json" className={TEXT_LINK}>
            XVOIS platform card
          </a>{" "}
          describes the platform’s own A2A endpoint and skills.
        </p>
        <p className="mt-3 max-w-measure text-muted">
          For the requests below, fill <code>[a2a-endpoint]</code> from the Agent Card’s <code>supportedInterfaces</code> entry for A2A 1.0
          JSON-RPC. Use a fresh <code>[message-id]</code> for every new request.
        </p>
      </Section>
      <Section
        id="search"
        title="2. Search by budget"
        description="Use search_offers with a currency, unit-price limit and billing unit when your buyer specifies one. Keep the applicable filters on follow-up requests."
      >
        <CodeBlock full>
          {request(endpoint, {
            data: { action: "search_offers", maxUnitPrice: { currency: "[currency]", amount: "[max-unit-price]" } },
          })}
        </CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Fill in an ISO currency code and a numeric budget using the offer’s price units. XVOIS uses whole rupiah for IDR. The filter
          compares unit prices before taxes and fees. If the buyer specifies a billing period, add <code>billingUnit</code> to the request
          data with a value such as <code>once</code> or <code>per_month</code>. The answer includes offer IDs, their sources and any seller
          purchase links.
        </p>
      </Section>
      <Section
        id="availability"
        title="3. Check availability"
        description="Use the id of an offer from the search. A live answer needs a source that the seller has connected."
      >
        <CodeBlock full>{request(endpoint, { data: { action: "check_availability", offerId } })}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          With a connected source, <code>basis</code> is <code>seller_live</code>. Without one, <code>state</code> is <code>unknown</code>{" "}
          and the last look at the website comes separately. Do not tell a buyer that it is in stock then.
        </p>
      </Section>
      <Section
        id="quote"
        title="4. Request a signed quote"
        description="The quote signs an approved price for a short time. If taxes or fees are unknown, the total is an estimate."
      >
        <CodeBlock full>{request(endpoint, { data: { action: "request_quote", offerId } })}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Verify the signature before you rely on the price. When the signed quote has a <code>checkoutUrl</code>, use that destination. The
          separate <code>buyUrl</code> is a general seller link and can be a contact link. Not every seller signs quotes: look for{" "}
          <code>request_quote</code> in its Agent Card.
        </p>
      </Section>
      <Section
        id="verify"
        title="5. Verify the signature"
        description="Quotes are signed with Ed25519. Public keys are published as a JSON Web Key Set (JWKS)."
      >
        <CodeBlock full>{`[the-website-url]${SELLER_JWKS_PATH}\n${agent}/jwks.json`}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Use the seller’s JWKS or the delegated JWKS on XVOIS when the seller has enabled delegation. The delegated URL responds only while
          permission is active. Match the signing key ID to <code>kid</code>, then check the signature, seller, offer ID and expiry.
        </p>
        <a href="/.well-known/xvois-quote-schema.json" className={LINE_LINK}>
          Quote JSON Schema
        </a>
      </Section>
      <Section id="bridge" title="6. Use the browser action bridge">
        <p className="max-w-measure text-muted">
          The Open Agentic Web manifest declares a read action named <code>request_quote</code>. Pass the seller domain, the offer ID, and
          an optional quantity. The result holds the signed quote. Accepting terms, ordering, and checkout need their own buyer flow.
        </p>
        <a href="/agent-manifest.json" className={LINE_LINK}>
          Open Agentic Web manifest
        </a>
      </Section>
      <Section
        id="buyer-checkout"
        title="Request checkout as a registered Buyer Agent"
        description="For a connected production seller, send a signed quote to the XVOIS A2A endpoint with your registered bearer credential."
      >
        <p className="max-w-measure text-muted">
          Use <code>prepare_checkout</code> to get an approval link. The buyer signs in and approves the quote before continuing to the
          seller. Use <code>get_checkout_status</code> with the returned approval ID to check the order.
        </p>
        <a href={`${BUYER_SETUP.href}#request-access`} className={LINE_LINK}>
          Request checkout access
        </a>
      </Section>
      <Section
        id="ask"
        title="Or just ask"
        description="A plain text message is a question. The agent answers from what the owner approved."
      >
        <CodeBlock full>{request(endpoint, { text: "How much does it cost?" })}</CodeBlock>
      </Section>
      <Section id="files" title="Files for programs" description="Each one is public and follows an open format.">
        <ul>
          {FILES.map(({ path, name, detail }) => (
            <li key={path}>
              <a href={path} className={LINE_LINK}>
                {name}
              </a>
              <span className="text-muted">: {detail}</span>
            </li>
          ))}
        </ul>
        <p className="mt-6 text-muted">
          For integration support, email{" "}
          <a href={SUPPORT_MAILTO} className={TEXT_LINK}>
            {SUPPORT_EMAIL}
          </a>
          .
        </p>
      </Section>
    </GuidePage>
  );
}
