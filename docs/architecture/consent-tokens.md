# Consent tokens and receipts

When an owner approves an action, the control plane signs that decision with Ed25519 and sends it to your
action handler. Your handler can check it with a public key, so it does not have to trust the network or XVOIS.

## Check a token in your handler

1. Read the public key once with an owner or agent token, and save it in your own configuration:

   ```bash
   curl -H "Authorization: Bearer <workspace token>" http://127.0.0.1:4174/api/signing-keys
   ```

   Never read the key from the request that you are checking.
2. Copy [`examples/verify-consent.mjs`](../../examples/verify-consent.mjs) into your project. It has no dependencies.
3. Check every request before you do anything:

   ```js
   const consent = verifyConsent(request.headers["x-xvois-consent"], {
     publicKey: process.env.XVOIS_CONSENT_PUBLIC_KEY,
     url: "https://hotel.example/book", // exactly as you registered it
     method: request.method,
     idempotencyKey: request.headers["idempotency-key"],
     body, // the parsed JSON body
   });
   ```

   It throws when anything does not match. Answer 403 and do nothing.
4. Store the `idempotency-key` with your result. If the same key comes again, return the stored result and do
   not repeat the action. Workspace members can read a token on the receipt, so a valid token alone does not
   prove that a request is new.

Two cases need care:

- **No header.** The owner turned approval off for this low-risk action, so there is no consent to prove. Refuse
  the request if your action always needs consent.
- **`GET` handlers.** Arguments arrive as query text and the task fields are not sent. Rebuild the arguments with
  their original types before you hash them, or use `POST`.

## What the token contains

Format: `base64url(canonical JSON) + "." + base64url(signature)`. Canonical JSON has sorted keys and no spaces.

| Field | Meaning |
| --- | --- |
| `typ` | Always `xvois-action-consent` |
| `keyId` | Which key signed. Information only: use the key that you saved |
| `consentId`, `workspaceId`, `taskId`, `stepIndex` | The decision and the step it belongs to |
| `capabilityId`, `capabilityVersion`, `capabilityFingerprint` | The exact action definition that the owner approved |
| `argsHash` | SHA-256 of the canonical arguments |
| `method`, `url`, `handlerHash` | Where the action may go. The hash also covers the handler id and headers, without secret values |
| `policyHash` | The policy that applied |
| `idempotencyKey` | Same value as the `idempotency-key` header |
| `issuedAt`, `expiresAt` | Valid for every allowed attempt plus one minute, counted from the decision |
| `actor` | Role of the token that decided. Never text from the caller |

## Receipts

A receipt keeps the sent token in `consentToken` and has its own signed `token` with `typ` `xvois-action-receipt`.
That token covers the HTTP status, the SHA-256 of the response body, the arguments hash, the handler hash and
the SHA-256 of the consent token. Check it with `verifyCompact(token, publicKey)` from `@xvois/trust`.

A receipt proves what the handler answered. It does not prove that the seller did the work.

## When consent stops counting

- The handler, the capability, the policy or the arguments changed after consent was requested. The consent is
  canceled, nothing runs, the approval call answers 409, and a new consent waits for a decision.
- The owner's approval of the handler does not cover the current capability. The task fails with
  `OWNER_APPROVAL_INVALID`. Register the handler again to approve the new definition.
- The consent expired, was denied, or was canceled.

## When the outcome is unknown

Sometimes the control plane cannot know whether the action happened:

- **The handler did not answer in time.** This also holds when the policy allows more attempts and a later one gets an
  error. If a later attempt succeeds, the step succeeds.
- **The control plane stopped during the call.** The step is saved as running before the handler is called, so the next
  start finds it.

The step and task then become `outcome_unknown` with code `OUTCOME_UNVERIFIED`, and the audit log gets
`step.outcome_unknown`. The step does not run again and later steps do not start. Ask the handler what happened, using
the idempotency key in the message.

By default a step has one attempt. If the owner sets `maxAttempts` higher, a timed-out call is repeated within the same
step with the same idempotency key, so the handler must recognise that key.
