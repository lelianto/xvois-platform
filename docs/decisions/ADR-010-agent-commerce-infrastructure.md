# ADR-010 — Agent-to-Agent Commerce Infrastructure

Date: 2026-12-30

Status: Accepted product direction

## Product decision

**XVOIS is the commerce infrastructure for AI agents.**

> Commerce for the Agentic Web. XVOIS enables AI agents to discover businesses, exchange offers, and complete transactions across the web while keeping business owners in control.

- **For sellers** — Make your business discoverable and transactable by AI agents.
- **For buyers** — Find what you need. Let your agent do the work.

The MVP is **Seller Agent Infrastructure**. A business owner can turn an existing website into a discoverable Seller Agent that responds using approved catalog, prices, and permissions. The long-term product combines this seller infrastructure with an **open Agent Commerce Network** for XVOIS and third-party agents. This updates the product focus and delivery order in [ADR-007](ADR-007-two-sided-platform.md) and [ADR-009](ADR-009-deal-agent.md). The owner controls what each seller capability can do, and the buyer authorizes consequential actions.

Vois, including voice and text, is a Buyer Agent client. The browser remains an execution environment for tools, consent, and seller-hosted handoff. Website Intelligence drafts catalogs and capabilities from source pages for owners to review. The Deal Agent remains a seller capability for configurable pricing and owner escalation. Autonomous negotiation is deferred.

## Architecture

Buyer Agents and Seller Agents interact through five logical layers in the existing modular platform.

| Layer | Responsibility |
| --- | --- |
| Agent Discovery | Find businesses, products, Seller Agents, and capabilities using manifests, `.well-known` discovery, and the seller directory. |
| Agent Communication | Route structured requests, responses, and task status through protocol adapters. |
| Trust & Authorization | Verify domain control, enforce seller permissions and buyer consent, scope and revoke delegation, and record decisions for audit. Domain proof establishes control of the domain. |
| Commerce Protocol | Share commerce contracts for offers, quotes, orders, payment references, and receipts across adapters. Separate quotes serve requests that need custom terms. |
| Execution & Integration | Onboard sellers through Website Intelligence and connect authoritative seller systems for catalog, pricing, availability, checkout, and order status. Use approved APIs or seller-hosted flows for writes. |

Keep the capability and commerce models as the source for published artifacts. Use A2A for agent discovery and messaging, MCP to expose tools, and OpenAPI and JSON Schema for API contracts. Continue with UCP for the seller-hosted checkout pilot. Evaluate ACP when a partner needs that checkout interface and AP2 when a concrete use case calls for agent payment mandates. Seller and payment-provider systems remain authoritative for checkout and payment outcomes. [A2A specification](https://a2a-protocol.org/latest/specification/) · [MCP specification](https://modelcontextprotocol.io/specification) · [UCP checkout](https://ucp.dev/specification/shopping/checkout/) · [Agentic Commerce Protocol](https://www.agenticcommerce.dev/)

## Payment orchestration and delegation

For the first pilot, use the seller's existing hosted checkout. Vois prepares the checkout, the buyer authorizes payment with the seller's provider, and XVOIS reconciles the original checkout with the seller's paid order. Payment credentials stay with the provider. Use the same seller-hosted approach for other integrations where the buyer authorizes each payment. [Pilot integration](../integrations/ucp-sellers.md)

Delegated payments are future work. Start with one seller, one provider, and explicit approval in Vois for a specific purchase. Show the seller, item, final total including tax, currency, and any renewal terms. Require new approval if those terms change. Before enabling unattended purchases, enforce revocable limits for the seller, amount, validity window, and recurring charges on the server. Record the authorization, provider payment reference, and seller order together. Repeat attempts must produce one charge, and provider requests for buyer authentication must return control to the buyer. [AP2 specification](https://github.com/google-agentic-commerce/AP2/blob/main/docs/ap2/specification.md)

Stripe is an option for a seller that supports tokenized, off-session payments with the buyer's consent. Evaluate Stripe Connect if XVOIS takes on payment orchestration across connected seller accounts. Neither integration is required for the first pilot. [Stripe Setup Intents](https://docs.stripe.com/api/setup_intents) · [Stripe Connect](https://docs.stripe.com/connect)

## Delivery gates

| Phase | Scope | Evidence to advance |
| --- | --- | --- |
| 1. Turn Websites into Seller Agents | P0. Ingest a website, draft a structured catalog and pricing, verify the domain, collect owner approval, and publish discovery and quotation capabilities. | One real seller completes onboarding. An external agent discovers its published capability and gets a verifiable quote that matches the approved terms. Pausing the capability prevents new quotes. |
| 2. Connect Buyer Agents | P1. Integrate independent buyer agents, normalize requests and responses, retrieve offers, and compare consistent totals and terms. | One independent Buyer Agent discovers and retrieves offers from at least two Seller Agents through documented interfaces, with a clear response for unsupported capabilities. |
| 3. Enable Transactions | P1 after MVP validation. Bind buyer authorization to the commercial terms, create checkout or an order through an enabled seller integration, and reconcile the outcome using authoritative seller evidence. | An end-to-end sandbox run proves the flow and its retry behavior. A production transaction then links the buyer authorization, approved terms, seller order, and completion evidence. |
| 4. Open the Agent Commerce Network | Expand third-party interoperability, publish SDKs and onboarding guides where adoption warrants them, and evaluate negotiation under explicit limits. | Independently operated Buyer and Seller Agents complete verifiable transactions through documented interfaces that other partners can implement. |

Local browser tests exercise seller onboarding through quote withdrawal, independent buyer discovery and quote comparison across two seller fixtures, and Vois checkout from authorization through verified seller completion. Two partner sellers have completed separate sandbox runs. Production validation still requires a reconciled order with a deployed seller. [Repository entry points](../../README.md) · [UCP seller integration](../integrations/ucp-sellers.md)

## North Star and supporting measures

**Successful Agent-Mediated Transactions** counts distinct production seller orders whose completion is verified. Each counted order must link an identifiable Buyer Agent and Seller Agent interaction to the buyer's authorization, approved terms, and an authoritative seller record. For paid orders, that evidence must also establish payment through the seller or its provider. A buyer can finish at seller-hosted checkout if the order is traceable to the authorized agent interaction. Count each order once using the seller identity and seller order ID, in the period of verified completion. Quotes, handoffs, unpaid checkouts, and sandbox orders are progress signals tracked separately.

**Cross-agent successful transaction rate** divides verified completions by all distinct authorized production purchase attempts in a cohort where the Buyer Agent and Seller Agent are built by different organizations. Use the same follow-up window for every attempt and select it before the pilot. Count retries under the same purchase attempt, and include failures and unresolved attempts in the denominator when the window closes. Report the numerator and denominator together.

| Advantage | Measure |
| --- | --- |
| Network | Distinct buyer–seller agent pairs with a successful commerce interaction in the reporting period. |
| Seller integration | Active sellers with an owner-enabled live commerce capability. |
| Trust | Share of authorized purchase attempts that end in a verified transaction within the cohort window. |
| Commerce intelligence | Share of buyer requests eligible for matching that lead to acceptance of a matched offer. |
| Developer ecosystem | Third-party agents and integrations with a successful supported operation in the reporting period. |

Before transaction completion is available, track seller onboarding through first verified quote and external quote success as MVP validation signals.

## Defensibility and the Commerce Relationship Graph

Start with useful seller integrations and layer in cross-agent discovery. Implement owner permissions and domain proof in the MVP, then deepen delegation and audit as transaction capabilities expand. Use verified outcomes to improve discovery and matching before expanding SDK and partner distribution. Publish documented interfaces and preserve portability so sellers can use multiple platforms.

At P2, derive the Commerce Relationship Graph from verified relationships among Buyer Agents, Seller Agents, businesses, products, offers, authorizations, orders, and payment references. Capture stable identifiers and provenance in the transaction flow first. Build out the graph once the pilot demonstrates reliable reconciliation and a specific matching use case with a measurable baseline. Apply the agreed purpose, consent, access, and retention rules before reusing data for analytics. Use payment references for reconciliation and keep payment credentials with the provider.
