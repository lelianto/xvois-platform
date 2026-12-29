# Offer and Quote

Design spec for the two objects added by ADR-006.

Implementation status (2026-12-23): steps 1 through 7 are implemented with tests, at schema version 0.2.0. Shapes shared
with other packages are fixed in `commerce-contracts.md`.
Live E2E (2026-12-21): compiled live seller-a.example and seller-c.example, served the bundles locally with CORS, issued and verified a signed seller A quote (Start, 99,000 IDR), and ran the official check_site.mjs page check locally: PASS with page.model skipped because no model key was set.

- Offer schema, fingerprint, extraction, bundle artifacts, serve endpoint, and CLI options.
- Quote schema, deterministic validation, HMAC/Ed25519 signing and verification in `@xvois/trust`.
- Quote capability builder, deterministic `offer_pricer` in the runtime, and `POST /api/quotes` plus
  `GET /api/quotes/:id` in the local control plane.
- Quote desk demo page at `/quote-desk` with the Verified badge, live TTL countdown, tamper button,
  and spending limit switch.

- `Offer` = a priced, time-bound thing for sale. Produced at compile time, lives in the bundle.
- `Quote` = an answer to one buying request, valid until a stated time. Produced at runtime, signed,
  never stored in the bundle.

Scope of this spec: schema, invariants, validation, artifact layout, and protocol mapping. Order,
consent binding and payment are defined in ADR-006 phase C and are only referenced here.

## 1. Alignment with ADR-006

| ADR-006 statement | This spec |
| --- | --- |
| `Offer`: item, price, currency, taxes, availability, terms, expiry, source capability | Sections 3 and 4 |
| `Quote`: built from a request (dates, quantity, destination), valid until a time, signed snapshot | Sections 5 and 6 |
| Offer derived from page data, schema.org, or an owner handler | Section 4.2 |
| Tier 0 needs no owner action and no money | Section 7 publish gates |
| Deterministic validation, never an LLM | Section 8 |
| Payment data never enters XVOIS | No payment field exists in either object |

Two findings from reviewing ADR-006 against the current code:

1. **The local consent signature is an HMAC with a per-workspace secret.** A third-party buying agent
   cannot verify it. So a quote signature is only meaningful to the workspace until asymmetric keys
   exist. The spec makes the signer pluggable and marks HMAC as local-only (section 6.3). Action consents and
   receipts have used Ed25519 since then; see `consent-tokens.md`.
2. **A displayed price is not always a firm price.** "From 500k" cannot be approved by a buyer. The
   spec separates `priceType` (`fixed`, `from`, `range`, `quote_only`) and `priceBasis` (`firm`,
   `indicative`) so that only a firm quote can reach consent.

## 2. Conventions inherited from the current code

- Money is an integer in minor units plus an ISO 4217 currency code. No floats. The exponent comes
  from a small ISO 4217 table (IDR 0, JPY 0, USD 2, KWD 3). A missing currency fails validation.
- Hashing and signatures use the canonical JSON in `@xvois/trust` (`canonicalStringify`, already used
  by `hashActionArguments`). Key order never changes a hash.
- Zod schemas live next to the object definition. Types are inferred, not written twice.
- Ids follow the capability rule: `^[a-z][a-z0-9_]*$`, maximum 64 characters.
- Timestamps are ISO 8601 UTC strings.
- Nothing in `packages/compiler` or `packages/trust` calls a model.

## 3. Offer schema

File: `packages/compiler/src/offers/schema.ts`.

```ts
export const OFFERS_SCHEMA_VERSION = "0.2.0";

export const moneySchema = z.object({
  amount: z.number().int(),          // minor units, >= 0 unless a discount line
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export const offerKindSchema = z.enum(["product", "service", "booking"]);
export const billingUnitSchema = z.enum(["once", "per_night", "per_hour", "per_person", "per_month"]);
export const priceTypeSchema = z.enum(["fixed", "from", "range", "quote_only"]);
export const availabilityStateSchema = z.enum(["in_stock", "out_of_stock", "on_request", "unknown"]);

export const offerPriceSchema = z.object({
  priceType: priceTypeSchema,
  billingUnit: billingUnitSchema,
  amount: moneySchema.optional(),     // required when priceType = fixed
  minAmount: moneySchema.optional(),  // required when priceType = from | range
  maxAmount: moneySchema.optional(),  // required when priceType = range
  tax: z.object({
    treatment: z.enum(["included", "excluded", "unknown"]),
    ratePercent: z.number().min(0).max(100).optional(),
  }),
  fees: z.array(z.object({
    kind: z.string().min(1),
    label: z.string().min(1),
    paidBy: z.enum(["seller", "buyer", "unknown"]),
    amount: moneySchema.optional(),   // no amount and no rate = the cost exists but is not known
    ratePercent: z.number().min(0).max(100).optional(),
    perUnit: z.literal(true).optional(), // amount is for each unit; left out = the offer does not say
  })).default([]),
});

export const offerAvailabilitySchema = z.object({
  state: availabilityStateSchema,
  checkedAt: z.string().datetime(),
});

export const offerTermsSchema = z.object({
  cancellation: z.string().min(1).optional(),
  fulfillment: z.object({
    mode: z.enum(["shipping", "pickup", "digital", "onsite"]).optional(),
    estimateText: z.string().optional(),
  }).optional(),
  notes: z.array(z.string()).default([]),
});

export const offerSchema = z.object({
  schemaVersion: z.literal(OFFERS_SCHEMA_VERSION),
  id: z.string().regex(/^[a-z][a-z0-9_]*$/).max(64),
  revision: z.number().int().min(1),
  kind: offerKindSchema,
  title: z.string().min(1),
  description: z.string().min(1),
  price: offerPriceSchema,
  availability: offerAvailabilitySchema,
  terms: offerTermsSchema,
  requestSchema: jsonSchemaSchema,      // what a buyer must send to get a quote
  capabilityId: z.string().optional(),  // source capability, when one exists
  source: z.object({
    adapter: z.string().min(1),         // "schema_org" | "page_table" | "owner" | "feed" | ...
    url: z.string().url(),
    sourceKey: z.string().min(1),       // sku, productID, gtin, or a normalized title
  }),
  evidence: z.array(evidenceSchema).min(1),
  confidence: z.number().min(0).max(1),
  observedAt: z.string().datetime(),
  validUntil: z.string().datetime(),
  status: z.enum(["discovered", "owner_confirmed", "verified", "disabled"]),
});
```

### 3.1 Field rules

- **`id`** is stable across recompiles. Derived from `source.sourceKey`: lowercase, non-alphanumeric
  runs to `_`, truncated to 64. If two items collide, append `_2`, `_3`, and record both.
  `sourceKey` order of preference: `sku`/`productID`/`gtin` from JSON-LD, feed id, API id, then the
  normalized title.
- **`revision`** starts at 1 and increments only when a fingerprint field changes (section 3.2).
- **`price`**: `fixed` requires `amount`. `from` requires `minAmount`. `range` requires `minAmount` and
  `maxAmount` with `minAmount <= maxAmount`. `quote_only` has neither. `amount`, `minAmount` and
  `maxAmount` must share one currency.
- **`tax.treatment`** is `unknown` when the page does not say. It is never read as "tax free".
- **`fees`** lists mandatory costs next to the price. An amount or rate appears only when the page states it.
- **Offers at `0.1.0`** still parse and come out as `0.2.0`: `included: true` becomes `included`, `included: false` with a
  rate becomes `excluded`, and `included: false` without one becomes `unknown`.
- **`availability.checkedAt`** is the time the page or API was actually read. It is never the compile
  time when the data is cached.
- **`validUntil`** = `observedAt` + the offer TTL policy. Default 86,400 s. Overridable per site via
  `--offer-ttl`. Computed at compile time so the bundle is deterministic. An approved offer is valid until its owner
  approval expires.
- **`requestSchema`** describes quote input: `{}` for a plain product, or properties such as `checkIn`,
  `checkOut`, `guests`. It reuses `jsonSchemaSchema` from the Capability IR.
- **`evidence`** must include the page or API URL and a locator (CSS selector, JSON pointer, or
  `jsonld:<type>`).

### 3.2 Offer fingerprint

`offerFingerprint(offer)` = SHA-256 over the canonical JSON of:

```text
id, revision-excluded: kind, title, price, terms.cancellation, requestSchema, source.url, source.sourceKey
```

Excluded on purpose: `status`, `evidence`, `confidence`, `observedAt`, `validUntil`, `availability`,
`description`. Availability changes often and must not break an existing owner approval. A price,
currency, billing unit, tax, fee, or request-shape change does break it.

The fingerprint lives in `@xvois/trust` next to `capabilityFingerprint`, and reuses the same
canonicalization.

### 3.3 Staleness

An offer is **stale** when `now >= validUntil`. Staleness is computed, not stored. A stale offer:

- is not shown to agents as current,
- cannot be quoted,
- stays in the bundle for diffing and recompile.

## 4. Extraction

### 4.1 sources

| Source | Adapter name | Fields taken |
| --- | --- | --- |
| JSON-LD `Product`, `Service`, `Offer`, `AggregateOffer` | `schema_org` | title, price, currency, availability, sku, gtin, offer URL |
| Pricing tables and structured price blocks | `page_table` | title, price text, unit, term text |
| Owner-declared offers | `owner` | all fields, written by the owner |
| Merchant feed or API | `feed` | all fields |

LLM output is never a source for `price`, `availability`, or `requestSchema`.

### 4.2 Parsing rules

- Price text is read against a whitelist (`offers/price-text.ts`). One word or symbol that the reader does not know makes
  the whole price `quote_only` with `confidence: 0.3`. It never drops the unknown part and keeps the number.
- `rb`, `ribu`, `jt`, and `juta` multiply rupiah amounts: `Rp 1,5 juta` is 1,500,000. `k` and `m` stay `quote_only`.
- A number that can be read two ways is refused: `$1.500`, or more decimals than the currency has. Nothing is rounded.
- JSON-LD numbers use `.` as the decimal mark: `1.500` KWD is 1.5 KWD, and `19.999` USD is refused.
- A billing period without a `billingUnit`, such as "per year", "per week", or "per user", gives `quote_only`.
- Page sentences such as "Prices exclude applicable taxes and payment provider fees" set the tax treatment and add a
  buyer-paid fee without an amount (`offers/price-terms.ts`). A conditional sentence never counts as "included".
- Copies of a page in other languages give one offer (`offers/merge.ts`). Pages are paired by a language part in the
  address (`/id/pricing`) or by `hreflang`. The address without a language gives the offer its identity.
- `fixtures/offers/price-corpus.json` holds more than 200 price texts with their expected reading. It runs with every test.
- A missing availability becomes `unknown`, never `in_stock`.
- `quote_only` offers are valid Tier 0 offers. They tell an agent "ask for a price", which is true.
- Compile emits at most 500 offers per site by default (`--max-offers`), highest confidence first.

## 5. Quote schema

File: `packages/trust/src/quotes.ts`.

```ts
export const quoteLineItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  kind: z.enum(["item", "fee", "discount", "shipping", "tax"]),
  billingUnit: billingUnitSchema.optional(),  // required for kind = item
  quantity: z.number().min(0),
  unitAmount: moneySchema.optional(),   // required for kind = item | fee | shipping
  amount: moneySchema,                  // signed: discount amounts are <= 0
});

export const quoteSchema = z.object({
  schemaVersion: z.literal("0.2.0"),
  quoteId: z.string().min(1),           // crypto.randomUUID() with a "q_" prefix
  issuedAt: z.string().datetime(),
  validUntil: z.string().datetime(),
  issuer: z.object({ name: z.string().min(1), keyId: z.string().min(1) }),
  merchant: z.object({
    domain: z.string().min(1),
    siteUrl: z.string().url(),
    name: z.string().min(1).optional(),
    workspaceId: z.string().optional(),
    verified: z.boolean(),
  }),
  offer: z.object({
    id: z.string().min(1),
    revision: z.number().int().min(1),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    priceType: priceTypeSchema,
  }),
  request: z.object({
    args: z.unknown(),
    hash: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  priceBasis: z.enum(["firm", "indicative"]),
  basisReasons: z.array(z.string().min(1)),   // empty when firm
  approvalRef: z.string().min(1).optional(),  // sha256 of the owner approval
  lineItems: z.array(quoteLineItemSchema).min(1),
  totals: z.object({
    subtotal: moneySchema,
    discount: moneySchema,
    tax: moneySchema,
    fees: moneySchema,
    shipping: moneySchema,
    total: moneySchema,
  }),
  terms: z.object({
    cancellation: z.string().optional(),
    fulfillmentEstimate: z.string().optional(),
    notes: z.array(z.string()).default([]),
  }),
  conditions: z.array(z.string()).default([]),
  signature: z.object({
    alg: z.enum(["hmac-sha256", "ed25519"]),
    keyId: z.string().min(1),
    value: z.string().min(1),            // base64url over the canonical payload
  }),
});
```

### 5.1 Meaning of the fields

- **`quoteId`** is unique per quote. Re-quoting the same request produces a new id, never a mutation.
  A quote is an immutable snapshot.
- **`request.args`** is the validated buyer input; `request.hash` = SHA-256 of its canonical JSON.
  The hash is what consent later binds to.
- **`priceBasis: "firm"`** means the merchant will honour `totals.total` until `validUntil`.
  **`"indicative"`** means it is an estimate. An indicative quote can be shown and compared, but
  cannot be selected or reach consent.
- **`basisReasons`** says in plain sentences why a quote is not firm. An indicative quote has at least one.
- **`issuer.keyId`** always equals `signature.keyId`. `signQuote` sets it.
- **`merchant.verified`** is true only when a valid owner approval stands behind the offer.
- **`totals.discount`** is stored as a non-negative amount; discount line items carry negative
  `amount`. The validator checks both ways agree.
- **`conditions`** holds facts the buyer must see before approving (minimum stay, resort fee, deposit).
  Free text, shown verbatim in the consent card.
- **No field holds a card, token, address or buyer identity.** The quote is about the merchant's side
  of a deal only.

### 5.2 Quote validity

- Default TTL: 900 s. Configurable per workspace with `quoteTtlSeconds`, clamped to 1..3600 (same
  shape as `consentTtlSeconds` in the existing `ActionPolicy`).
- A quote never outlives its offer or the owner approval behind it.
- A quote past `validUntil` is expired. The buyer must request a new one. The agent never extends a
  quote itself.

## 6. Signing

### 6.1 What is signed

`signature.value` is over the canonical JSON of the quote with `signature` removed, encoded as
UTF-8, in base64url.

### 6.2 Signer interface

```ts
export interface QuoteSigner {
  alg: "hmac-sha256" | "ed25519";
  keyId: string;
  sign(canonicalPayload: string): Promise<string>;
}
```

- **hmac-sha256**: local-only, key = workspace secret, `keyId` = first 12 hex of the key hash.
  Third parties cannot verify it. This covers phase B on a local control plane.
- **ed25519**: the merchant agent publishes its public key in its agent card. Any buyer agent can
  verify. Required from phase D. Key rotation adds a new `keyId`; old keys stay published for
  verification of existing quotes.

`hashQuote(quote)` is the SHA-256 of the canonical quote with its signature. Orders and consent refer to it.

### 6.3 Verification

`verifyQuote(tokenOrObject, { now, publicKeyOrSecret, expected })` returns
`{ valid, reasons, quote }`. It checks signature first, then expiry, then every `expected` binding
(offer id, revision, fingerprint, domain, request hash, totals). A failed check never returns a
partially trusted quote.

Pass a published key as `publicKey` (PEM, key object, or the raw base64url form of the seller key file). Then only an
Ed25519 signature passes. Otherwise anyone could use the public key as an HMAC secret and sign their own quote.

## 7. Where quotes come from

`packages/trust/src/pricing.ts` is the only place that prices an offer. The runtime and the control plane both call it.

| Function | Use |
| --- | --- |
| `priceOffer(input)` | Pure. Works out the lines, the totals, and whether the quote is firm. Throws `XvoisError` |
| `issueQuote(input, signer)` | `priceOffer` with a random `quoteId`, then signed |
| `verifyOfferApproval(offer, approval, { siteUrl, now })` | Checks an owner approval against the offer as it is now |
| `prepareQuote(input)` | The refusals and shared fields, for a price that an owner handler works out |

`priceOffer` refuses or downgrades. It never fills in a missing cost.

| Situation | Result |
| --- | --- |
| Offer is not in the newest bundle of its site, is disabled, or is out of stock | `OFFER_INVALID` |
| Offer has expired | `OFFER_STALE` |
| Offer comes from another domain than the site | `QUOTE_OFFER_MISMATCH` |
| Price is not fixed, is zero, or needs request details | `QUOTE_OFFER_NOT_QUOTABLE` |
| No valid owner approval | `indicative` |
| Tax is unknown, or excluded without a rate | `indicative` |
| A buyer fee has no amount, or nobody says who pays it | `indicative` |
| A fixed buyer fee without `perUnit` and a quantity above one | `indicative` |
| Request details that the price does not cover | `indicative` |
| None of the above | `firm` |

The control plane keeps older bundles as history. Only the newest bundle of each site counts for offers and capabilities.
An approval counts there only when the workspace verified the domain of the site.

### 7.1 Quote capability in the IR

`invocationSchema` gains one kind:

```ts
z.object({ kind: z.literal("quote"), offerId: z.string().min(1) })
```

Properties of a generated quote capability:

- `id`: `quote_<offerId>` (truncated to 64).
- `riskLevel`: `low` (it reads a price and creates no obligation).
- `permissions`: `[{ scope: "site:quote", reason: "Return a price for an offer", requiresApproval: false }]`.
- `inputSchema`: copied from `offer.requestSchema`.
- `outputSchema`: `{ $ref: "xvois://quote/0.2.0" }`, checked by `validateQuote`, not by JSON Schema
  alone.
- `execution.adapter`: one of two values.

| `execution.adapter` | When | Behaviour |
| --- | --- | --- |
| `offer_pricer` | `priceType = fixed` and no `requestSchema` properties | Deterministic. `priceOffer` prices it. `quantity` is a whole number. No network call |
| `owner_handler` | Everything else | Calls the control-plane handler registered for the quote capability with the validated request args |

A quote for `from`, `range`, or `quote_only` must come from `owner_handler`. It is always `indicative`, also when the
handler says `firm`, because XVOIS cannot check a price that the seller's service worked out.

### 7.2 Wire shape and storage

- Phase B: control plane serves `POST /api/quotes` with `{ offerId, request }` for the agent token.
  The response is a signed quote envelope. No money, no order, no side effect beyond the handler call.
- Issued quotes are stored in the control-plane state next to consents, keyed by `quoteId`, pruned
  after `validUntil` plus 1 hour. Expired quotes are kept until pruned because audits need them.
- `GET /api/quotes/:id` returns the stored snapshot, for dispute review.

### 7.3 A look at the website before signing

XVOIS opens the website of a published site before it signs one of its prices, for a quote and for a deal
(`packages/onboarding/src/price-check.ts`). It reads the home page and the page that the price comes from.

| The website | What happens |
| --- | --- |
| Shows the approved price | The price is signed. Buyers who ask within 5 minutes share this look |
| Shows another price | Nothing is signed (`OFFER_INVALID`). The agent stops saying the price until the owner approves the new one |
| Does not answer | Nothing is signed (`OFFER_STALE`), and the approval stays |

A price that only the owner gave is not on the website, so the approval is enough. Sellers that run from files are not looked up.

## 8. Deterministic validation

`validateQuote(quote, context)` returns `{ valid, reasons, totals }`. No model call. Every reason is
a plain sentence, the same style as `evaluateActionPolicy`.

Checks, in order:

1. **Schema.** Zod parse passes.
2. **Currency.** Every money value in line items and totals uses the same currency.
3. **Line arithmetic.** For `item`, `fee`, `shipping`: `amount = round(quantity * unitAmount)` in
   minor units. For `discount`: `amount <= 0`, and `subtotal` is computed before discounts.
4. **Totals.** `subtotal` = sum of `item` lines. `discount` = absolute sum of `discount` lines.
   `tax` = sum of `tax` lines. `fees` = sum of `fee` lines. `shipping` = sum of `shipping` lines.
   `total = subtotal - discount + tax + fees + shipping`. `total > 0`.
5. **Time.** `issuedAt <= validUntil`, and `validUntil - issuedAt <= quoteTtlSeconds`.
6. **Offer binding.** The offer exists in the installed bundle, is not `disabled`, is not out of stock, is not stale, and
   its current `revision` and `fingerprint` equal the quote's.
7. **Request.** `request.args` validates against `offer.requestSchema`, and `request.hash` equals the
   SHA-256 of its canonical JSON.
8. **Basis.** `priceBasis = firm` is required to leave comparison. A firm quote has no `basisReasons`, and an
   indicative quote has at least one. A fixed price can be indicative, for example when tax is unknown.
9. **Floor.** If the offer has `minAmount`, `total >= minAmount`; with `maxAmount`, `total <= maxAmount`.
   For `from` without `maxAmount` there is no ceiling here; the mandate cap is checked at consent
   time (phase C).
10. **Signature.** Verified by section 6.3.

New error codes, in `@xvois/shared`:

```text
OFFER_INVALID            OFFER_STALE              OFFER_DUPLICATE_ID
QUOTE_INVALID            QUOTE_EXPIRED            QUOTE_NOT_FIRM
QUOTE_SIGNATURE_INVALID  QUOTE_OFFER_MISMATCH     QUOTE_TOTAL_MISMATCH
QUOTE_REQUEST_INVALID    QUOTE_OFFER_NOT_QUOTABLE
```

## 9. Bundle and artifact layout

New files produced by compile:

```text
offers.json                  array of Offer, sorted by id
manifest.json                adds "offers": { schemaVersion, count, ids, quoteOnly }
capabilities.json            adds quote capabilities for eligible offers
offer-approvals.json         [{ offerId, approval }], written once an owner approves an offer
```

Rules:

- A bundle without `offers.json` is still valid (current bundles stay loadable). `IR_VERSION` bumps
  `0.2.0` to `0.3.0` because `invocationSchema` gains a kind; readers accept both.
- `serve` exposes `/.well-known/xvois-offers.json` with Tier 0 offers only: ids, titles, prices,
  availability, `observedAt`, `validUntil`. No owner-only fields exist in an Offer anyway.
- The manifest never copies prices. It holds ids and counts only, so a price change cannot create two
  sources of truth.

## 10. Publish gates

| Tier | Offer requirement | Gate enforced in |
| --- | --- | --- |
| 0 — readable | Valid schema, `evidence` present, not `expired`, not `disabled` | Compile + `check` |
| 1 — quotable | Status `owner_confirmed` or `verified`, owner approval bound to `offerFingerprint` and domain, quote capability published | Control plane install |
| 2 — orderable | Tier 1 plus a verified `owner_handler` quote capability and an active handler record | Phase C, control plane task creation |

`owner-approve` accepts either a capability id or an offer id. Offer approval reuses the
`OwnerApproval` record with `offerFingerprint` in `capabilityFingerprint`, so no new record type is
needed. A price change alters the fingerprint and forces a new approval before Tier 1 again.

Approving an offer does four things in the bundle:

1. It stores the approval in `offer-approvals.json`. It lasts 30 days, or `--valid-days`.
2. It sets the offer to `owner_confirmed`, valid until the approval expires.
3. It prices one unit as a test. If that works, the quote capability passes the publish gate and is published.
4. `xvois invoke <bundle-dir> quote_<offerId> --grant site:quote` then returns an unsigned quote without a model key.

A later `xvois compile` into the same directory keeps each approval whose offer is unchanged. It drops the others, holds
their quote capability back, and prints why.

## 11. Protocol mapping

All protocol artifacts are generated from the Offer and Quote objects. No protocol shape is stored in
a bundle as the source of truth.

| Protocol | Offer maps to | Quote maps to |
| --- | --- | --- |
| ACP checkout session | `line_items[].item.id`, title, unit price | Session line items, totals, expiry; merchant domain as seller id |
| UCP | Catalogue item (id, title, price, availability) | Checkout totals and expiry |
| AP2 | — | Mandate references `quote.hash` as the approved object |
| A2A | Skill parameter referencing `offerId` | Task result artifact with the signed quote |
| MCP | `quote_<offerId>` tool with `requestSchema` inputs | Tool result: the quote envelope |
| Schema.org | `Product`/`Offer` round-trip for Tier 0 pages | — |

Consent (phase C) will add `quoteId` and `quoteHash` to `ActionConsentPayload` so a consent cannot be
reused with a different quote. That is a forward extension; it is not part of this spec.

## 12. Implementation order

| Step | Files | Done when |
| --- | --- | --- |
| 1. Offer schema + fingerprint | `packages/compiler/src/offers/schema.ts`, `packages/trust/src/offers.ts` | Schema parses fixtures; fingerprint ignores status and availability, changes on price |
| 2. Extraction | `packages/compiler/src/offers/extract.ts` | JSON-LD and table fixtures produce offers with evidence; ambiguous price gives `quote_only` |
| 3. Bundle artifacts | `generator/generate.ts`, `protocol-adapters/oaw.ts`, `runtime/bundle.ts` | `offers.json` emitted; a bundle without it still loads; `/.well-known/xvois-offers.json` served |
| 4. Quote schema + validator | `packages/trust/src/quotes.ts` | All 10 checks covered by table-driven tests |
| 5. Signing | `packages/trust/src/quote-signing.ts` | HMAC sign and verify; tampered total, swapped offer and expired quote all rejected |
| 6. Quote capability | `offers/quote-capability.ts` (compiler), `runtime/execute.ts` (`offer_pricer`) | Fixed-price offer quotes with no network; other offers require a handler |
| 7. Control-plane endpoint | `packages/control-plane/src/*` | `POST /api/quotes` returns a signed quote for the agent token, stored and pruned |

Tests: unit tests per step, plus property tests for money invariants (line sums equal totals, no
negative total, currency never mixes) in the existing vitest + fuzz setup.

## 13. Out of scope

Order state machine, consent binding to a quote, payment and tokens, mandate checking, negotiation,
multi-merchant comparison, price history, and any LLM-based extraction. These belong to phases B–D of
ADR-006.
