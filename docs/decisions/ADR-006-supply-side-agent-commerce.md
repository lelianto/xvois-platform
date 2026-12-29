# ADR-006: Supply-side agent commerce — position, core objects, and readiness tiers

Date: 2026-12-21
Status: Accepted (concept; no vertical chosen yet)
Supersedes nothing. Extends ADR-001..ADR-005.
Partly superseded by [ADR-007](ADR-007-two-sided-platform.md) (2026-12-23): the supply-side-only position, the ban on a
consumer surface, the scope of the discovery index, and the test-only buying agent.

## Context

Market evidence as of December 2026:

- Most shoppers use AI for research (64.8% of U.S. online shoppers), but few let an agent finish
  checkout (9.6%). Agent-completed orders were about 1.94% of U.S. e-commerce orders in November 2026.
- The consumer surface is already held by Meta (Muse), xAI (Grok), OpenAI (ChatGPT), Google (Gemini),
  Anthropic and Instinct, each with its own wallet or payment token.
- Merchant readiness is the gap: of 1,157 large stores checked, about 42% publish a valid agent profile
  and about 19% of agent orders went through a protocol. 81% of agent orders came from agents reading
  the store's own pages. A third of merchants run bot checks they expect will block agents.
- Protocols exist and are open: ACP (OpenAI + Stripe, checkout sessions), UCP (Google + commerce
  platforms, catalogue/cart/checkout), AP2 (Google, now FIDO Alliance, signed mandates), plus MCP, A2A,
  WebMCP, Web Bot Auth, and card-network agent tokens (Visa Intelligent Commerce, Mastercard Agent Pay).

The W3C e-commerce workshop (September 2026) concluded that many protocols will coexist and that a
merchant should "publish once" instead of once per agent ecosystem.

## Decision

**XVOIS stays on the supply side.** It is the layer that makes a website findable and buyable by any
buying agent, without the merchant integrating a protocol by hand. XVOIS is not a shopping app, not a
consumer assistant, and not a payment company.

The unit of value changes from "a capability an agent can read" to **a purchase an agent can close,
with consent that can be proven**.

### One-sentence position

> For a site owner: XVOIS turns your website into something AI agents can ask, quote, and buy from —
> with limits you set and a record of everything that happened.

### What we do not build

- No consumer app, no consumer login, no chat UI as the main surface.
- No stored card data, no wallet, no fund holding. Payment stays with a PSP and card-network token.
- No browser automation of third-party sites as the main path.
- No vertical picked in advance. The layer must work for any site with a price and an order.

## Core objects

Every object that exists today either stays or grows. New objects are marked **NEW**.

| Object | Meaning | Status |
| --- | --- | --- |
| `Capability` | One thing the site can do (read a page, call an API, run an action). Already in the Capability IR. | Exists |
| `Offer` | **NEW.** A structured, priced, time-bound thing for sale: item, price, currency, taxes, availability, terms, expiry, source capability. Derived from page data, schema.org, or an owner handler. | Missing |
| `Quote` | **NEW.** An offer returned for a specific request (dates, quantity, destination), valid until a time. Signed snapshot so the buyer approves exactly what the merchant will honour. | Missing |
| `Order` | **NEW.** A checkout session with a strict state machine: `draft -> quoted -> selected -> consent_requested -> consent_granted -> payment_pending -> paid -> fulfilled`, plus `expired`/`canceled`/`payment_failed`. | Partial (tasks exist, not orders) |
| `Consent` | A human decision bound to a task, step, arguments hash and expiry. Already an HMAC token in the local control plane. | Exists (local HMAC) |
| `Mandate` | **NEW.** A standing permission: budget cap, category, merchant, period, expiry. Consent covers one action; a mandate covers a class of actions. Maps to AP2 mandates and card-network spend caps. | Missing |
| `Receipt` | Proof of what happened: order id, merchant, items, amounts, payment reference, consent record. Exists as a local record; must become signed and portable. | Partial |
| `AgentIdentity` | **NEW.** Who the buying agent is and who stands behind it (Web Bot Auth, Trusted Agent Protocol, signed agent card). | Missing |

### How the objects fit the authentication question

The seamless path is not "skip authentication". It is **move the question once, then prove it later**:

1. User sets a **mandate**: total cap, per-item cap, merchant list, expiry.
2. A payment token from the PSP or card network carries the same cap on the payment side.
3. Inside the mandate, checkout proceeds without asking again.
4. Outside the mandate, or above a risk threshold, the agent must stop and ask a human. This is the
   hard stop, not the default.
5. Every step emits a signed **consent** and **receipt**, so the decision can be audited even when no
   human was in the loop at that moment.

XVOIS implements the rule checker (deterministic, not an LLM) and stores the consent and receipt. The
PSP holds the money and the token.

## Readiness tiers

A site moves up the tiers; each tier is useful on its own. No tier requires the merchant to write code.

- **Tier 0 — Readable.** Public pages compiled into capabilities, offers and a manifest. Agents can
  discover and compare. No owner action, no money. Covers the 81% of agents that just read store pages.
  Must also declare agent access honestly: robots policy, agent identity, "we accept agents".
- **Tier 1 — Quotable.** Owner verified (domain + approval). Structured quote and availability
  capabilities, with expiry. No money moves. Lets an agent negotiate a real answer instead of guessing.
- **Tier 2 — Buyable.** Order state machine and consent, executed by an owner-registered handler with
  idempotency, receipts and audit. Payment in PSP test mode with a tokenized instrument.
- **Tier 3 — Settled.** Live payment token (network token or PSP wallet), signed offer/consent/receipt
  chain, refunds and fulfillment status events, agent identity recognized by merchant policy.

## Protocol stance

**Publish once, speak all of them.** The Capability IR and Offer model are the source of truth; protocol
artifacts are generated from it, never hand-written per protocol.

| Layer | What we emit | Why |
| --- | --- | --- |
| Read / discovery | MCP tools, WebMCP descriptors, A2A agent card, OpenAPI binding, `llms.txt` | Exists today |
| Checkout | ACP checkout session, UCP catalogue/cart/checkout | This is where agent orders actually close |
| Payment proof | AP2 mandate mapping (and card-network token fields) | Makes consent auditable and portable |
| Agent identity | Web Bot Auth / Trusted Agent Protocol headers, signed agent card | Lets the merchant tell a buying agent from a scraper |

New protocol support is an adapter over the IR. If a protocol changes, only the adapter changes.

## What changes in this repository

Ordered by dependency, not by calendar.

1. **Offer and Quote in the Capability IR.** Add a typed `Offer` object (product/service, price,
   currency, taxes, availability, terms, expiry, provenance). Extract it from schema.org
   Product/Service/Offer data and tables during compile. Add a `quote` capability kind.
   Design doc: `docs/architecture/offer-and-quote.md`.
2. **Protocol adapters from the IR.** ACP checkout session and UCP catalogue/checkout emitters, plus an
   AP2 mandate mapping for consent records. Keep A2A and MCP as they are.
3. **Control plane grows into a merchant agent.** Add the order state machine, quote endpoint with
   expiry, signed receipts (asymmetric keys, not only HMAC), and a mandate store checked by a
   deterministic validator before any handler runs.
4. **Agent access declaration.** Emit an agent policy file: accepted agent identity types, required
   auth, rate limits. Publish the headers/scaffold for Web Bot Auth and Trusted Agent Protocol so a
   merchant's bot protection can let real buying agents through.
5. **Freshness.** Change detection on compiled sites: recompile when a price or availability page
   changes, expire stale offers instead of serving them. Stale prices are the fastest way to lose both
   sides' trust.
6. **Discovery index.** A registry of compiled, owner-verified sites that buying agents can query.
   This is supply-side infrastructure, not a consumer catalogue. Only verified sites appear.
7. **Reference buying agent (test only).** A small internal client that acts as a buyer against our own
   merchant endpoints, to prove an agent can go quote to receipt. Not a product surface.

## Phases

Each phase ends with a gate. If a gate fails, do not start the next one.

| Phase | Content | Gate |
| --- | --- | --- |
| A — Readable offers | Offer extraction in compile, freshness, agent access declaration | An outside agent can read prices and availability from a compiled site without a custom integration |
| B — Quotes | Owner verification at scale, quote capability, signed quote snapshot, protocol adapters (ACP/UCP, no money) | A buying agent completes quote-to-order-draft against a verified site |
| C — Test checkout | Order state machine, mandates, consent, receipts, PSP test-mode payment, refunds | One end-to-end test order from an agent to a signed receipt, idempotent on retry |
| D — Live | Live PSP token, live payment, fulfillment events, dispute evidence, discovery index | One real paid order with a real merchant and a clean audit trail |
| E — Federation | Signed agent identity, cross-merchant comparison, negotiation within mandate bounds, hosted multi-tenant control plane | A merchant accepts agent orders from at least one ecosystem we do not operate |

## Non-negotiables

- A human consents before any charge, either directly or through a mandate they set.
- Every amount, merchant, and argument is bound to the consent and hashed.
- Payment data never enters XVOIS. No funds are held.
- Merchant content and agent messages are untrusted input. Rates, offers and mandates are validated by
  code, never by a language model.
- Every transition is idempotent and audited, and the user can see the full trail.
