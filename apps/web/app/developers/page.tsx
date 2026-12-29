import type { Metadata } from "next";
import { Section } from "@/components/page-container";
import { ToolPage } from "@/components/tool-page";
import { LINE_LINK } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { exampleSeller } from "@/lib/server/example-seller";
import { MCP_SERVERS } from "@/lib/server/mcp-http";
import { publicUrlFromEnv } from "@/lib/server/platform";
import { getSellers } from "@/lib/server/sellers";
import { sharePage } from "@/lib/server/share";

export const runtime = "nodejs";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("developers", {
    title: "Connect an AI agent",
    description: "Find sellers, search approved prices by budget, check availability and request signed quotes over MCP or A2A.",
    path: "/developers",
  });

const FILES = [
  { path: "/openapi.json", name: "OpenAPI", detail: "The HTTP API for agents, with its fields and errors" },
  { path: "/llms.txt", name: "llms.txt", detail: "A short map of XVOIS for language models" },
  { path: "/llms-full.txt", name: "llms-full.txt", detail: "The same with the whole guide, in one file" },
  { path: "/.well-known/ai-catalog.json", name: "AI catalog", detail: "MCP servers, agents and skills in one list" },
  { path: "/.well-known/api-catalog", name: "API catalog", detail: "The APIs, in the format of RFC 9727" },
  { path: "/.well-known/agent-card.json", name: "Agent Card", detail: "XVOIS itself as an A2A agent" },
  { path: "/.well-known/agent-skills/index.json", name: "Agent skills", detail: "A skill that teaches an agent to get a price" },
] as const;

/** One complete request, ready to run. */
const request = (address: string, part: { data: object } | { text: string }) =>
  `curl -X POST ${address} \\
  -H "Content-Type: application/json" -H "A2A-Version: 1.0" \\
  -d '${JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "SendMessage",
    params: { message: { messageId: "m-1", role: "ROLE_USER", parts: [part] } },
  })}'`;

export default async function DevelopersPage() {
  const site = publicUrlFromEnv();
  const domain = (await exampleSeller(getSellers()))?.domain ?? "shop.example";
  const agent = `${site}/agents/${domain}`;
  const offerId = "OFFER_ID";
  return (
    <ToolPage
      title="Connect an AI agent"
      lead="Every seller on XVOIS answers other agents over MCP and A2A 1.0. You need no account and no key."
    >
      <Section
        id="mcp"
        title="Add XVOIS to your assistant"
        description="An assistant that supports MCP needs only this address. It can then find sellers, ask them and get signed quotes."
      >
        <CodeBlock full>{`${site}${MCP_SERVERS.sellers.path}`}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Do you have an agent of your own here? Add <code>{`${site}${MCP_SERVERS.sites.path}`}</code> as well. After you sign in, your
          assistant can look at your websites, have them read again, or pause an agent. The steps below use A2A instead.
        </p>
      </Section>
      <Section
        id="find"
        title="1. Find a seller"
        description="The directory lists the live agents. Each one has an Agent Card that says what it can do."
      >
        <CodeBlock full>{`curl ${site}/agents\ncurl ${agent}/agent-card.json`}</CodeBlock>
        <a href="/agents" className={LINE_LINK}>
          Open the directory (JSON)
        </a>
        <p className="mt-3 max-w-measure text-muted">
          When a seller has also published its card at <code>/.well-known/agent-card.json</code>, you can start with the seller’s own
          domain. Use the A2A address declared by the card.
        </p>
      </Section>
      <Section
        id="search"
        title="2. Search by budget"
        description="You can filter by query, offerIds, kind, billingUnit, maxUnitPrice, or limit. Send all filters again to narrow a search."
      >
        <CodeBlock full>
          {request(`${agent}/a2a`, { data: { action: "search_offers", maxUnitPrice: { currency: "USD", amount: 2_000 } } })}
        </CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Amounts are in the smallest unit, so 2000 is USD 20.00. The filter compares unit prices, before taxes and fees. An offer in
          another currency does not match. The answer has the offers, their sources and, where the seller set one, the link to buy.
        </p>
      </Section>
      <Section
        id="availability"
        title="3. Check availability"
        description="Use the id of an offer from the search. A live answer needs a source that the seller has connected."
      >
        <CodeBlock full>{request(`${agent}/a2a`, { data: { action: "check_availability", offerId } })}</CodeBlock>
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
        <CodeBlock full>{request(`${agent}/a2a`, { data: { action: "request_quote", offerId } })}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Verify the signature before you rely on the price. When the signed quote has a <code>checkoutUrl</code>, use that destination. The
          separate <code>buyUrl</code> is a general seller link and can be a contact link. Not every seller signs quotes: look for{" "}
          <code>request_quote</code> in its Agent Card.
        </p>
      </Section>
      <Section
        id="verify"
        title="5. Verify the signature"
        description="Quotes are signed with Ed25519. The public key of each seller is a small file."
      >
        <CodeBlock full>{`curl ${agent}/keys.json`}</CodeBlock>
        <p className="mt-3 max-w-measure text-muted">
          Read the active quote key at <code>/.well-known/xvois-keys.json</code> on the seller’s domain. Use the XVOIS key file when it
          states that the seller delegated verification to XVOIS. Check the seller, offer ID, and expiry as well as the signature.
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
        id="ask"
        title="Or just ask"
        description="A plain text message is a question. The agent answers from what the owner approved."
      >
        <CodeBlock full>{request(`${agent}/a2a`, { text: "How much does it cost?" })}</CodeBlock>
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
      </Section>
    </ToolPage>
  );
}
