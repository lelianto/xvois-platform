# Commerce contracts

Shapes that several packages share. Change a shape here first, in its own commit.

## 1. Seller key file

The seller hosts `https://<domain>/.well-known/xvois-keys.json` (CORS `*`, `no-store`). It is the trust
root: a buyer trusts the seller's domain, and the seller withdraws XVOIS by removing a key.

```json
{
  "version": 1,
  "domain": "shop.example",
  "keys": [
    { "keyId": "xvois-2026-12", "alg": "ed25519", "publicKey": "<raw 32 bytes, base64url>", "use": ["quote", "receipt"], "status": "active" }
  ]
}
```

A verifier must reject the quote when the file cannot be read, `domain` differs from
`quote.merchant.domain`, or the key is missing, not `active`, or not for that `use`. A key found inside a
quote or on an XVOIS domain is never trusted. If the browser has no Ed25519, say "cannot be verified in this browser".

## 2. Offer and quote 0.2.0

- `offer.price.tax`: `{ "treatment": "included" | "excluded" | "unknown", "ratePercent"?: number }`.
- `offer.price.fees`: `[{ "kind": string, "label": string, "paidBy": "seller" | "buyer" | "unknown", "amount"?: Money, "ratePercent"?: number, "perUnit"?: true }]`, default `[]`.
- Offers at `0.1.0` still parse: `included: true` becomes `included`; `included: false` with a rate becomes `excluded`; without one, `unknown`.
- Every quote item line has `billingUnit`. Quotes add `basisReasons: string[]`, `issuer: { name, keyId }`, and `approvalRef?: string`.
- `quoteHash` is sha256 hex of `canonicalStringify(quote)`, signature included. Exported from `@xvois/trust` as `hashQuote(quote)`.

## 3. Pricing, exported from `@xvois/trust`

```ts
interface IssueQuoteInput {
  offer: Offer; // taken from the newest bundle only
  request: unknown;
  siteUrl: string;
  approval?: OwnerApproval; // offer id in capabilityId, offerFingerprint in capabilityFingerprint
  now: string;
  ttlSeconds?: number;
  workspaceId?: string;
}
priceOffer(input: IssueQuoteInput): Omit<Quote, "signature">; // pure, throws XvoisError
issueQuote(input: IssueQuoteInput, signer: QuoteSigner): Promise<Quote>;
verifyOfferApproval(offer: Offer, approval: OwnerApproval | undefined, options: { siteUrl: string; now: string }): OwnerApprovalCheck;
```

`priceOffer` alone decides `firm`, by the table in section 4.3 of the plan. A bundle directory keeps offer
approvals in `offer-approvals.json`: `[{ "offerId": string, "approval": OwnerApproval }]`.

## 4. Store

`Store` in `@xvois/store`. `MemoryStore`, `SqliteStore`, and `FirestoreStore` pass one shared suite.
`createStoreFromEnv()` opens the one named by `XVOIS_STORE` (`memory`, `sqlite`, `firestore`). Cloud Run accepts only `firestore`.
All three refuse what Firestore cannot hold: an id is 1 to 1000 printable ASCII characters without `/` (hash anything a
caller supplies), a filter uses one top-level field, and a document is at most 900,000 bytes of JSON.
Collections for orders: `orders`, `mandates`, `mandate_usage`, `outbox`, `webhook_endpoints`.

## 5. Orders

Types in `packages/commerce/src/types.ts`, transitions in section 6.4.1 of the plan. `@xvois/commerce` exports:

```ts
class OrderService {
  constructor(options: { store: Store; now?: () => string; verifyQuote: (quote: unknown) => Promise<Quote>; consentSigner: CompactSigner; approvalBaseUrl: string });
  place(input: { buyerId: string; idempotencyKey: string; quote: unknown; mandateId?: string }): Promise<{ order: Order; created: boolean; approvalUrl?: string }>;
  approve(input: { orderId: string; approvalToken: string; decision: "approve" | "deny"; humanId: string }): Promise<Order>;
  act(input: { orderId: string; actor: OrderActor; action: "accept" | "decline" | "fulfill" | "complete" | "dispute" | "resolve" | "cancel"; note?: string }): Promise<Order>;
  get(input: { orderId: string; actor: OrderActor }): Promise<Order>;
  sweep(limit?: number): Promise<{ checked: number; changed: number; deleted: number }>;
}
```

The approval link holds a random single-use token. The store keeps only its hash. An agent can never
approve its own order: approval needs that link opened by a person, or a mandate signed by a person.

`CompactSigner` in `@xvois/trust`: `{ alg: "ed25519"; keyId: string; sign(payload: object): Promise<string> }`,
giving `base64url(canonicalStringify(payload)) + "." + base64url(signature)`; verify with
`verifyCompact(token, publicKey)`. Consent and receipts use it.

`createCompactSigner(privateKey, keyId?)` takes a raw 32-byte seed (base64url), a PEM key or a `KeyObject`, and also
exposes `publicKey` in the section 1 format. The signature covers the UTF-8 bytes of
`canonicalStringify(payload)`, not the base64url text. `verifyCompact` is synchronous and never throws. It returns
`{ valid: true, reasons: [], payload }` or `{ valid: false, reasons }`; `publicKey` is that raw key, a PEM key or a
`KeyObject`. Every payload carries `typ` and `keyId`, and the verifier checks `typ`: `xvois-action-consent` and
`xvois-action-receipt` belong to the control plane, so orders use other values.

## 6. A2A 1.0 actions on xvois.com

`POST /a2a`, header `A2A-Version: 1.0`, JSON-RPC `SendMessage`, `GetTask`, `CancelTask`. The Agent Card is at
`/.well-known/agent-card.json` with `supportedInterfaces`. A message holds exactly one data part:

| `action` | Other fields | Result |
| --- | --- | --- |
| `list_offers` | `seller?` | `{ offers: Offer[] }` in a message |
| `request_quote` | `seller`, `offerId`, `request?` | `{ quote: Quote }` in a message |
| `place_order` | `quote`, `mandateId?` | Task. `messageId` is the idempotency key |
| `get_order` | `taskId` on the message | Task |
| `complete_order`, `dispute_order`, `cancel_order` | `taskId` on the message, `reason?` | Task |

Task metadata: `{ "xvois": { "test": true, "state": OrderState, "orderId", "quoteId", "approvalUrl"?, "receipt"? } }`.
States: `consent_requested` and `fulfilled` map to `TASK_STATE_INPUT_REQUIRED`; `consent_granted` to
`TASK_STATE_SUBMITTED`; `accepted` to `TASK_STATE_WORKING`; `completed` to `TASK_STATE_COMPLETED`; `declined` to
`TASK_STATE_REJECTED`; `canceled` and `expired` to `TASK_STATE_CANCELED`; `disputed` to `TASK_STATE_INPUT_REQUIRED`.

A buyer identifies itself with `Authorization: Bearer <buyer key>`. Reading offers and quotes needs no key.
The website takes no orders: order actions are always refused there.

### One agent per seller

Every seller with a valid owner approval also has its own agent. `GET /agents` lists them.

| Address | Content |
| --- | --- |
| `/agents/<domain>/agent-card.json` | Agent Card. The owner can copy it to `/.well-known/agent-card.json` on the seller's domain |
| `/agents/<domain>/a2a` | `ask` (`question`), `list_offers`, `request_quote` (`offerId`, `request?`). A plain text message is a question |
| `/agents/<domain>/keys.json` | Public key of this seller, for `/.well-known/xvois-keys.json` on the seller's domain |

`ask` returns a text part and a data part: `{ answered, sources, offerIds, seller, basis: "owner_approved" }`. The text only
quotes approved prices and pages. `answered: false` means that no approved content clearly answers the question.

Data comes from what the owner approved at `/sites/<domain>`, or from a folder `XVOIS_SELLERS_DIR/<domain>`, which wins.
`XVOIS_SELLER_MASTER_KEY` (32 random bytes or more, base64) gives every seller its own signing key, except the one in `XVOIS_QUOTE_KEY_DOMAIN`, which publishes its own. Without it, those agents answer questions and offer no quotes.

An A2A client that refuses endpoints on another origin must be told to trust `https://xvois.com` before it follows a card
on the seller's domain. In `createA2aClient` that is `trustedEndpointOrigins`.

## 7. Webhooks

Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64 HMAC-SHA256>`).
Body: `{ "id", "type": "order.<state>", "at", "test": true, "data": { "orderId", "sellerDomain", "state", "quoteId" } }`.
Events are written to `outbox` in the same transaction as the order.
