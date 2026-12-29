# Control plane and execution plane

## Control plane (implemented via CLI)

Website ingestion, robots.txt, discovery adapters, HTML analyzer, Capability IR, verification, publish
gate, artifact generation (`agent-manifest.json`, `<network>.network.json`, `links.json`,
`capabilities.json`, `discovery.json`, `webmcp-tools.json`, `webmcp.js`, `.well-known/nsdeploy/site.json`,
`.well-known/agent-card.json`, `mcp-tools.json`, `llms.txt`). Today it runs as a CLI command; later it moves
into the API and worker.

Owner tooling added in this slice:

- `xvois domain-token <url>` creates a verification challenge for the well-known file or DNS TXT method.
- `xvois verify-domain <url> --token <token>` verifies the challenge and writes a domain verification record
  (token hash, method, domain, verifiedAt).
- `xvois owner-approve <bundle-dir> <capability-id> --owner <name> --domain-record <file>` validates a
  domain-verified owner approval fingerprint-bound to the capability, moves the capability to
  `owner_confirmed` (via draft), records `owner` evidence, optionally marks permissions as
  approval-required (`--require-approval`), regenerates bundle artifacts, and writes
  `owner-approvals.json`. Write-action execution runs through the local action control plane described below.
- `xvois registry publish|list|rollback` stores validated bundles as immutable content-hashed snapshots
  under `.xvois-data/registry`, with an index pointer and rollback. No database or remote registry yet.

Owner tooling also includes the local action control plane (`@xvois/control-plane`):

- `xvois control-plane [--port 4174] [--data-dir .xvois-data] [--host ...] [--allow-loopback]` starts a local
  HTTP API and bootstraps one workspace on first start, printing an owner token and an agent token once
  (tokens are stored as SHA-256 hashes).
- Workspace roles: owner tokens can install bundles, verify domains, register handlers, set policies, and
  approve or deny consents; agent tokens can read action metadata, start tasks, read task/consent state,
  cancel tasks, and read audit entries. Owner-only routes answer agent tokens with HTTP 403.
- Routes: `POST /api/bundles` (validated via `loadBundleFromFiles`, immutable content hash), `POST
  /api/domains/challenge` (the token of this workspace), `POST /api/domains/verify` (well-known file or DNS TXT), `POST /api/handlers` (domain-verified handler URL +
  fingerprint-bound owner approval; high-risk capabilities are rejected), `PUT /api/policies/:capabilityId`,
  `GET /api/actions`, `GET /api/handlers`, `GET /api/tasks`, `POST /api/tasks`, `GET /api/tasks/:id`, `POST
  /api/tasks/:id/cancel`, `GET /api/consents?status=...`, `GET /api/consents/:id`, `POST
  /api/consents/:id/approve|deny`, `GET /api/signing-keys`, and `GET /api/audit`.
- State lives in `control-plane.db` (SQLite). Every change starts from the newest state under a write lock, so several
  processes can share a data directory. Signing keys live apart from it in `control-plane-keys.json`, readable by the
  current user only, or are derived from `XVOIS_CONTROL_PLANE_MASTER_KEY` (32 random bytes or more). An older
  `control-plane.json` is imported once and kept as `control-plane.json.bak`; new signing keys replace the old secret.
- Audit entries name the authenticated token as `actor`. What a caller says about itself is kept in `onBehalfOf`.
- Tasks are durable: steps pause at `awaiting_consent`. A consent is bound to the handler, capability, policy and
  arguments as they were when it was requested, and any difference cancels it and asks again. The owner approval is
  checked before every step. Approval signs an Ed25519 consent token that the handler receives in `x-xvois-consent`; see
  `consent-tokens.md`. A step is saved as running before the call, and becomes `outcome_unknown` if the handler times out or the process dies.
  Each step calls the registered handler with `idempotencyKey =
  taskId:stepIndex`, SSRF checks, timeout, response byte cap, and no redirects. A 2xx response stores a
  signed receipt (status, content type, redacted body preview, body hash, duration); failures mark the step and task
  failed with a redacted message. Deny, cancel, and expiry are recorded in the audit log.
- Handler credentials are referenced by environment variable name (`authEnv`) and resolved at call time;
  they are never written to state files or returned by list endpoints.

The Next.js Studio UI lives in `apps/web` and calls the local Studio API through a server-side route
(`/api/xvois/compile` → `XVOIS_STUDIO_URL`, default `http://127.0.0.1:4173/api/compile`). The token, if needed,
is forwarded as a bearer header; the browser never calls the Studio API cross-origin. The `Actions &
approvals` page (`/actions`) talks to the control plane through `/api/xvois/control-plane/*` →
`XVOIS_CONTROL_PLANE_URL` (default `http://127.0.0.1:4174`) with the workspace token forwarded server-side,
and renders a custom consent dialog with an action summary before approve/deny.

## Execution plane (minimal runtime implemented)

Per the Open Agentic Web MVP specification, execution happens in the visitor's browser with a
visitor-chosen model key. The bundle is data only.

Implemented runtime path:

- `xvois studio` serves a local UI that compiles a public URL into `.xvois-data/bundles/`, launches the
  runtime for that bundle, and shows capabilities, held-back items, discovery adapters, and a runtime preview.
- `xvois serve <bundle-dir>` serves bundle files, the static browser runtime (`/` and `/runtime.js`), bundled
  fonts (`/fonts/*`), the A2A Agent Card (`/.well-known/agent-card.json`), and `/api/page?url=...` plus
  `/api/read?url=...` for published `api_read` capabilities.
- `/api/page` and `/api/read` only load URLs declared by published capabilities in that bundle. Other URLs get HTTP 403.
  `/api/read` validates query arguments against the capability input schema and forwards only declared query parameters.
- The browser runtime lists published read capabilities with status `verified`. It checks
  permissions deterministically: only low-risk capabilities with granted scope `site:read` and no
  approval requirement can run. For `api_read`, it renders the declared query parameters in custom
  accessible dropdowns (enum/boolean) and text inputs (no native number spinners), then sends validated
  arguments through `/api/read`.
- The visitor chooses DeepSeek or Gemini and enters a model API key in the browser. The key stays in the
  page and is sent only to the selected provider (`api.deepseek.com` or
  `generativelanguage.googleapis.com`). It is never sent to the XVOIS server.
- The runtime logs events (`request_received`, `capability_selected`, `arguments_validated`,
  `permission_checked`, `page_loaded`, `api_called`, `model_called`, `completed`, `failed`) and verifies that
  the answer is non-empty, its supporting quote appears in the loaded page, and its `sourceUrl` equals the
  loaded page URL.
- `xvois invoke` runs the same deterministic checks server-side through `@xvois/runtime` with the configured
  LLM provider (`DEEPSEEK_API_KEY`, `GOOGLE_AI_STUDIO_API_KEY`, or `XVOIS_LLM_PROVIDER=openai-compatible`
  with `XVOIS_LLM_BASE_URL`/`XVOIS_LLM_API_KEY`) and the AI budget ledger. The ledger reserves estimated spend
  atomically under its cross-process lock, settles actual usage, and releases reservations on provider
  failure.
- `xvois mcp <bundle-dir>` serves published `read_page` and `api_read` capabilities to MCP clients over
  stdio (newline-delimited JSON-RPC 2.0). Clients must send `initialize` before other requests. Only
  runnable kinds are listed, every `tools/call` requires the capability scope through `--grant`, and
  arguments and permissions are enforced by `@xvois/runtime`. `--approve` satisfies capabilities that require
  approval. `tools/list` paginates with an opaque `cursor`/`nextCursor` (default 50 tools per page, max
  100). Requests run concurrently; `notifications/cancelled` aborts the matching request via `AbortSignal`
  and suppresses its response. Rate limits (default 120 per minute per tool) are charged only after
  validation/permission checks pass and are configurable with `--rate-limit`, `--rate-limit-window`, or
  `--no-rate-limit`. Messages are capped at 1 MB without buffering an oversized line whole. Tool failures
  come back as MCP tool errors; diagnostics go to stderr. `read_page` returns structured content;
  `api_read` returns text only because its OpenAPI output schema is not enforced. The server version comes
  from the root package version; supported MCP protocol versions live in one sorted list.
- `xvois serve` also exposes a local A2A 1.0 JSON-RPC endpoint at `POST /a2a` (plus the public Agent Card).
  It supports `SendMessage`, `GetTask`, and `CancelTask`, without streaming. The server has two layers in
  `@xvois/protocol-adapters`. `handleA2aRequest` is the protocol core: request in, status and body out, with
  no HTTP server. An `A2aActionSet` is the action layer: `createSkillActions` runs a bundle's published
  `read_page`/`api_read` skills, and `createCommerceActions` offers quotes and test orders with the business
  logic injected. Held-back or unsupported kinds are rejected. Skill tasks live in process memory. `/a2a` shares same-origin and auth-token
  checks with `/api/*`; default scopes are `site:read` with `userConfirmed` false.
- `webmcp-tools.json` and `webmcp.js` are emitted for published low-risk read capabilities without approval
  requirements. `createWebMcpRuntime` registers descriptors into a WebMCP model context, forwards arguments
  and `AbortSignal`, validates argument objects, and cleans up registrations.

Write-action execution in this slice is local: an owner registers an HTTP handler for a write capability,
then tasks run that handler with human consent, per-step idempotency, receipts, and audit. Not implemented
yet: browser automation for write actions, session manager, action planner, payment/PSP integration or
hosted checkout, step-up 2FA, A2A streaming/push, persisted A2A tasks, hosted multi-tenant control plane
(PostgreSQL, object storage, queue/worker, SSO/RBAC, billing), and execution adapters for discovered
OpenAPI operations beyond the single verified public one.
