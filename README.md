<div align="center">

<img src="docs/design/brand/xvois-symbol.png" alt="XVOIS logo" width="150">

# XVOIS

**The Commerce Infrastructure for AI Agents.**

**Today, turn your website into a Seller Agent that AI agents can discover and ask for a quote.**

[Website](https://xvois.com) · [Get a signed quote](https://xvois.com/quote-desk) · [Run it](#run-it) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

</div>

Prices on a website are written for people. An AI agent that reads them has to guess the number of users, the tax or yesterday's
change. XVOIS gives a website an agent of its own. The agent answers with prices that the owner approved, trades a discount for a
commitment inside the owner's rules, and signs every offer so that anyone can check it.

Built for the [Open Agentic Web](https://github.com/cognizant-ai-labs/agentic-web) challenge.

Seller onboarding is the first step toward an open commerce network where agents can discover businesses, exchange offers,
and complete authorized transactions. See the [product direction, rollout, and success metrics](docs/decisions/ADR-010-agent-commerce-infrastructure.md).

## How a deal works

1. **A website becomes an agent.** Enter an address. XVOIS reads the public pages and drafts the prices. The owner corrects the
   draft, proves the domain with one line of text, and approves it.
2. **A buyer's agent asks for a price.** "What would 50 users cost?" It can ask over A2A 1.0, over MCP, or on the website.
3. **The agent trades, it does not give in.** A lower price needs something in return: more users, or a year in advance. The same
   terms always give the same price, however often or cleverly somebody asks.
4. **A person decides the rest.** A request outside the rules goes to the owner. No agent can agree to a deal, for either side.
5. **The offer is signed.** The buyer's browser checks the Ed25519 signature itself. Change one digit and the check fails.

## What keeps it safe

- **Code sets prices, not a model.** A model can read a question and repeat a price, but it never decides one. No text from a buyer or
  a website reaches the pricing rules.
- **Your model key stays in your browser.** The chat on the home page runs the site's published agent network in your tab. The key
  goes to the provider you choose and to nobody else, XVOIS included.
- **The page asks before anything leaves.** Contacting another site or sending a request to a seller opens a dialog that names the
  destination and the content. The model never sees the contact you type there.
- **Websites are untrusted data.** They are read behind an SSRF guard, in a separate thread without secrets, and are never followed
  as instructions.
- **XVOIS takes no payment and holds no money.** The buyer pays at the seller.

More in the [threat model](docs/security/threat-model.md). Found a problem? See [SECURITY.md](SECURITY.md).

## Run it

You need Node.js 22.13 or newer. No account, key or cloud service is needed.

```bash
npm install
npm run web
```

Open http://localhost:3000. To run the checks:

```bash
npm run verify       # types, lint, format and unit tests
npm run build:web
npm run test:web     # browser tests of that build, with a scripted model. Needs Google Chrome
```

`.env.example` explains every setting. To run your own copy with accounts and sellers, read
[self-hosting](docs/self-hosting.md).

For seller-hosted checkout onboarding and validation, read [Connect a seller checkout to XVOIS](docs/integrations/ucp-sellers.md).

## Talk to it from your own agent

Every live seller has an agent card, and buyers can connect an assistant to `https://xvois.com/mcp/sellers` without signing in.

```bash
curl -s https://xvois.com/a2a -H 'Content-Type: application/json' -H 'A2A-Version: 1.0' -d '{
  "jsonrpc": "2.0", "id": "1", "method": "SendMessage",
  "params": { "message": { "messageId": "m1", "role": "ROLE_USER", "parts": [
    { "data": { "action": "list_offers", "seller": "shop.example" } } ] } }
}'
```

`https://xvois.com/agents` lists the sellers to use here. The site also describes itself at `/llms.txt`, `/openapi.json` and
`/.well-known/ai-catalog.json`.

## Use a part of it

The packages do not depend on the website. They are not on npm yet, so use them from this repository.

| Package | What it does |
| --- | --- |
| `packages/compiler` | Reads a website: SSRF-guarded crawl, `robots.txt`, prices and capabilities, each with its source |
| `packages/trust` | Offers, pricing, signed quotes, owner approval, domain proof |
| `packages/protocol-adapters` | Open Agentic Web files, A2A 1.0, MCP and WebMCP |
| `packages/onboarding` | From an address to a live agent: drafts, approval, daily check, deal rules |
| `packages/identity` | Sign-in with a code, Google or a passkey, and limited access for agents |
| `packages/store` | One storage interface for memory, SQLite and Firestore |
| `packages/ai` | Model providers behind one interface, with a hard budget |
| `packages/runtime`, `packages/commerce`, `packages/control-plane`, `packages/shared` | Running a bundle, test orders, approvals of actions, shared code |
| `apps/web` | The website, its agent and its API |
| `apps/cli` | The `xvois` command: compile, check, audit and serve a website. See [the command line](docs/cli.md) |

## Open Agentic Web

The site publishes `agent-manifest.json`, `links.json` and its agent network, and runs that network in the visitor's browser. Tools
are marked `read` or `irreversible`, and the page asks before an irreversible one. `.github/workflows/conformance.yml` runs the
[official checker](https://github.com/cognizant-ai-labs/agentic-web/tree/main/conformance) on every pull request. The
[protocol mapping](docs/protocol/official-spec-mapping.md) shows where each requirement is met.

## Limits

- Prices that a page draws with JavaScript often need the owner to type them.
- An agent of a buyer has to send its person to the page of the deal. That is on purpose.
- XVOIS proves who controls a domain, not that the business is honest.
- There was no external security audit. `npm audit` reports advisories in `cheerio`, which has no fix yet; the
  [threat model](docs/security/threat-model.md#residual-risks) says how they are contained.

## Contributing and licence

[CONTRIBUTING.md](CONTRIBUTING.md) says how to start. The code is under the [AGPL-3.0](LICENSE): who changes it and offers it to
others, also over a network, shares the changed source. For a closed product there is a [commercial licence](COMMERCIAL.md). Neither covers
the XVOIS name, logo and mascot, or the marks of other companies in `apps/web/public/brand/agents`: see [NOTICE](NOTICE).
