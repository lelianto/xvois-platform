# ADR-007: One platform with two sides, and where XVOIS may act

Date: 2026-12-23
Status: Accepted (direction; nothing in this record is built yet unless it says so)
Supersedes parts of ADR-006, listed below. The rest of ADR-006 stays in force.

[ADR-010](ADR-010-agent-commerce-infrastructure.md) updates the product positioning and order of work.

## Context

ADR-006 placed XVOIS on the supply side only: it makes a website usable by buying agents that other companies run.
The owner has since set a wider goal. People should be able to state what they want, by voice or text, and have it done
across businesses. Businesses should be able to open themselves to AI agents without rebuilding their website.

Two facts shape how far XVOIS can go:

- **Understanding a site is not the same as being able to transact there.** A public URL is enough to read products and
  prices. A dependable order needs the owner's permission and a connection to the owner's system.
- **Many sites limit bots.** ADR-006 records that a third of merchants run bot checks they expect will block agents.
  A buyer flow that needs checkout on every site would fail often, and might break the rules of those sites.

## Decision

### 1. One platform, two sides

XVOIS serves buyers and sellers with one engine: the same capability model, trust rules, consent and receipts.
They are not two products under one name.

- **Buyers bring demand.** They state a goal and its limits. XVOIS finds, compares and, where allowed, completes it.
- **Sellers bring supply.** They choose what agents may do on their site, under their own rules.

Voice is a way in, not the product. Shopping is one example. The model must also fit booking, SaaS and services.

> XVOIS makes the web usable by AI agents: people say what they need, and businesses decide what agents can do.

### 2. XVOIS transacts only with sellers that joined

A seller has **joined** when its domain is verified and its owner has enabled at least one capability. Each capability is
allowed on its own. Joining to answer questions does not allow orders.

| | Seller joined | Seller has not joined |
| --- | --- | --- |
| What XVOIS does | Whatever the owner enabled, up to a completed order | Read public pages, compare, hand over |
| Price shown | Confirmed by the seller | Read from the page, with the time it was read |
| Last step | Buyer consents, order is created, both sides get proof | The seller's own page opens, and the buyer finishes there |
| What XVOIS stands behind | The order matches what the buyer approved | Where and when the information was read |

If a joined seller has not enabled the step the buyer needs, XVOIS hands over in the same way.

On a site that has not joined, XVOIS does not fill a cart, sign in, submit a form, or pay. This holds even when the buyer
asks for it.

### 3. The path follows the need, not a quote

Every path has the same shape: request, official answer, consent when there is a consequence, action, proof.
A quote is one kind of official answer.

| Need | Path | Separate quote step |
| --- | --- | --- |
| Ask a question | Ask, answer | No |
| Buy at a fixed price | Choose, consent, order | No. The price is locked when the buyer consents |
| Book by date or stock | Check, hold, consent, order | Short and automatic |
| Ask for a custom price | Send the need, receive an offer, consent | Yes |
| Change or cancel something | Ask, consent if needed, done | Only when it costs money |

### 4. Rules that keep both sides' trust

- **Neutral order of results.** A joined seller gets a label, never a higher place. Payment to XVOIS never changes the
  order. The buyer can see why a result was suggested.
  *Since 2026-12-28 the search page shows sellers with an agent and other websites in two groups with their own titles, because
  a buyer can do different things with them. Inside a group the order comes from the search, and being joined or paying does
  not change it.*
- **Respect refusals.** XVOIS follows `robots.txt` and does not work around bot protection. Some shops will be missing
  from results, and the page says so when it matters.
- **The buyer sees what was understood.** Spoken limits are shown on screen before the search and can be corrected.
  Consent to an order is given on screen, not by voice alone.
- **Hand-overs are counted without personal data.** The totals show a seller what joining would bring.

## What changes in ADR-006

| ADR-006 | Now |
| --- | --- |
| "XVOIS stays on the supply side", "not a consumer assistant" | Replaced by section 1 |
| No consumer app, no consumer login, no chat UI as the main surface | Replaced. A buyer page is part of the product. Sign-in is allowed only where an order needs it |
| The discovery index is "not a consumer catalogue", and only verified sites appear | Replaced. Buyers can search it, and sites that have not joined can appear with their label |
| The reference buying agent is for tests only | Replaced. The buyer page is the first real client. Outside agents keep the same access |
| No browser automation of third-party sites as the main path | Made stricter by section 2 |
| No stored card data, no wallet, no fund holding | Unchanged |
| No vertical picked in advance | Unchanged for the technology. The first sellers may come from one field |
| Core objects, readiness tiers, protocol stance, non-negotiables | Unchanged |

## Order of work

First of all, every approved website becomes a live agent that other agents can reach, without a code change for each
seller. The owner put this first on 2026-12-23.

The next proof also comes before this list: one buyer with a monthly budget, one real seller, one completed purchase. It
tests the part that is hard to copy, so its result
decides whether the steps below keep this order.

Each step ends with a gate. If a gate fails, do not start the next one.

| Step | Content | Gate |
| --- | --- | --- |
| 1. Compare | One search and comparison engine for both kinds of seller, with comparable product data | One request returns correct, sourced results from several sites, with the right label on each |
| 2. Join | A seller verifies the domain and enables capabilities on the web, without a terminal | Three sellers outside the owner's own projects join without our help |
| 3. Buyer page | Text first, then voice over the same flow | A new user reaches a joined seller or a hand-over without instructions |
| 4. Orders | Consent, the order in the seller's own system, status, cancellation | One real order is confirmed by a seller, and a retry does not create a second one |
| 5. Payment | Paid through each seller's own checkout. XVOIS checks the budget and records the result | Amounts match at XVOIS, the seller and its payment provider |

Steps 1 and 2 can run side by side. Negotiation and reputation come after step 5.

## Consequences

- The buyer side is useful before many sellers join, because comparing works on public pages.
- Hand-overs give sellers a measured reason to join.
- The first search page supports a listed-price limit for approved seller offers. Comparison of signed totals is available in a configured
  email-sending pilot. A consumer demo is parked on
  the branch `park/consumer-demo` and must be reviewed against this record before any of it is reused.
- Reading many sites costs more and brings duties: rate limits, freshness, and removal when a site asks.
- The capability model needs links between steps, such as stock, then cart, then order.

## Open questions

1. Which field do the first sellers come from?
2. How does an order reach a seller that has no API: email, WhatsApp, or an inbox in XVOIS?
3. What do sellers pay for, and when? The neutrality rule limits the options.
4. How is a site that has not joined added to the index, and how does its owner ask to be removed? *Answered on 2026-12-28:
   there is no index. A web search finds sites for each request, and XVOIS reads their prices.
   It keeps the name, prices, source and time of reading for 7 days (1 day without a price), and nothing of the web search.
   A price for each piece, measure or year is shown with that unit. It is never an offer, so it cannot be approved, signed or paid here.
   An owner asks on `/search`, and the operator hides the domain.*
