# ADR-003: Phase 2 hardening — MCP, owner flow, registry, protocols, Next UI

Date: 2026-12-20
Status: Accepted

## Context

A list of open P3 issues and missing local capabilities was prioritised: hardcoded MCP version, missing
`tools/list` pagination, sequential/no-cancel MCP calls, unstreamed custom `fetchImpl` bodies, rate limits
charged on invalid calls without a CLI knob, protocol-version maintenance, `--approve` being inert,
owner flow / domain verification / versioned registry, WebMCP + A2A breadth, a real Next.js UI, fuzzing,
the budget check/record race, and the `css-what` advisory. The hosted control plane (PostgreSQL, object
storage, queue/worker, SSO/RBAC, billing, centralized audit) requires infrastructure and credentials and
stays out of this slice.

## Decisions

1. **Single version source.** `@xvois/shared` exports `XVOIS_VERSION` read from the root `package.json`; MCP
   `serverInfo`, `xvois version`, compiler user agent, and generated compiler metadata use it. Schema and IR
   versions remain separate semver fields.
2. **MCP hardening.**
   - `MCP_PROTOCOL_VERSIONS` is a sorted constant list; `MCP_LATEST_PROTOCOL_VERSION` is the last entry.
   - `tools/list` paginates with opaque base64url offset cursors and a configurable page size (default 50,
     cap 100); invalid cursors return `-32602`.
   - Requests are dispatched concurrently over stdio; `notifications/cancelled` aborts the matching
     in-flight `AbortController` and suppresses the response. `AbortSignal` flows through
     `invokeCapability` into loaders, the model provider, and `safeFetchHtml`.
   - Rate limiting moved to a runtime `onAuthorized` hook after argument/permission checks; CLI exposes
     `--rate-limit`, `--rate-limit-window`, and `--no-rate-limit`.
3. **Streaming caps for custom fetch.** `FetchResponseLike` gains an optional streaming `body`; both
   `pinnedRequest` and custom `fetchImpl` paths enforce `maxBytes` without buffering whole bodies, reject
   oversized declared `content-length` early, keep the timeout active through body reads, and propagate
   external `AbortSignal`.
4. **Atomic budget reservations.** `BudgetLedger` adds `reserve`, `settleReservation`, and
   `releaseReservation` under the cross-process ledger lock, plus reservation TTL pruning. Gemini reserves
   before the call, settles actual usage, and releases on failure. `assertCanSpend` remains for callers
   that only check.
5. **Owner flow, domain verification, registry.**
   - Trust helpers create/verify well-known-file and DNS-TXT domain challenges, hash tokens, validate
     records, fingerprint stable capability definitions (ignoring status/evidence), create/verify
     owner approvals bound to capability/version/fingerprint/domain/owner/time/expiry, and transition
     capabilities to `owner_confirmed` with `owner` evidence. Non-low-risk capabilities require `owner`
     evidence in the publish gate.
   - CLI: `domain-token`, `verify-domain`, `owner-approve` (validates before writing, updates bundle
     artifacts, preserves `discovery.json`, writes `owner-approvals.json`). `owner-approve
     --require-approval` makes MCP `--approve` meaningful for approval-gated published capabilities.
   - `@xvois/protocol-adapters` adds a local filesystem registry with validated bundle publication,
     immutable content-hashed snapshots, idempotent republish, conflict rejection, index listing, rollback
     pointer, and hash-verified loading. CLI: `registry publish|list|rollback`.
6. **Protocol breadth.**
   - WebMCP: descriptors for low-risk read capabilities, `webmcp-tools.json`, an escaped browser scaffold
     `webmcp.js`, and `createWebMcpRuntime` with disposal and AbortSignal handling.
   - A2A: non-streaming JSON-RPC server/client (`message/send`, legacy `tasks/send`, `tasks/get`,
     `tasks/cancel` rejection for completed tasks) with in-memory tasks and typed `A2A_ERROR` client
     failures. `xvois serve` exposes the Agent Card and `POST /a2a` behind the same origin/auth checks as
     `/api/*`. Streaming/push/persisted tasks remain future work.
7. **Next.js Studio UI + shared design rules.** `apps/web` uses Next.js (webpack build), Tailwind CSS v4,
   and shadcn-style components; core logic stays in framework-agnostic packages. The UI calls the Studio API
   through a server-side proxy route so cross-origin rules are not weakened. Design rules: no AI slop,
   no native browser `<select>` dropdowns or arrows jammed right, no native `alert`/validation bubbles
   (custom toast/inline validation), Poppins body + Manrope display capped at semibold, mobile-friendly.
   These rules are also applied to the vanilla runtime/Studio assets (custom dropdowns for model and
   API enum/boolean arguments, bundled woff2 fonts, custom URL validation).
8. **Security testing.** Seeded deterministic fuzz tests cover URL/IP policy, argument validation/regex,
   HTML extraction, and MCP JSON-RPC; adversarial unit tests cover streaming caps, cancellation,
   concurrency, budget reservations, owner approval, registry tampering, and A2A errors. External formal
   penetration testing remains open.
9. **css-what advisory.** Forcing `css-what@8.1.0` via npm overrides did not apply cleanly with this
   npm/workspace lockfile setup, so the override was reverted. The risk is tracked and documented (static
   selectors only).

## Consequences

- All previously open local P3 items are closed; hosted control plane, write-action execution, A2A
  streaming/push, and external penetration testing remain open and are documented as limits.
- Next.js local builds use a cross-platform wrapper (`scripts/web-cli.mjs`) with the WASM SWC fallback so
  builds work on machines where the native SWC binary is unavailable/blocked.
- `npm run verify` covers CLI and web typecheck, lint, format, and all tests; CI additionally runs
  `npm run build:web`.
