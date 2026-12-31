# ADR-009: The deal agent is the main product

Date: 2026-12-27
Status: Accepted by the owner
Changes the order of work in ADR-007. The rest of ADR-007 stays in force.

[ADR-010](ADR-010-agent-commerce-infrastructure.md) replaces this record's product positioning and order of work. The Deal
Agent remains a seller capability with owner-defined pricing and escalation.

## Context

Making a website readable for AI agents is useful, but standards and large platforms can make it a free feature. Software buyers already
have agents that negotiate for them. Sellers still answer price requests by hand.

The first negotiation demo in this repository lowered the price 4% each time the buyer asked, up to 16%, and got nothing back.

## Decision

1. The main product is an agent that takes a price request to an agreed offer, for software companies that sell with custom quotes.
2. A discount is always an exchange. It comes from terms that the owner set, such as quantity or paying a year in advance. The same terms
   always give the same price.
3. Outside those terms, a person decides. The agent cannot widen its own authority, and text from a buyer never enters the price.
4. The agent serves people first and other agents with the same rules later.
5. Agreeing to an offer is not an order. XVOIS takes no payment.
6. The two-sided platform stays the long-term direction. XVOIS does not negotiate for the buyer against a seller that it represents.

## Consequences

- Negotiation moves ahead of orders and payment in the order of ADR-007. Reputation does not.
- Discount steps can be found by trying quantities, like a wholesale price list. Secret discounts stay with the owner.
- Requests hold contact details, so the feature stays off on the live site until a privacy page is published.
- A discounted deal needs its own payment link, because the normal buy link opens the full price.
