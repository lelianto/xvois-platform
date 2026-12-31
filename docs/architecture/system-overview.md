# System overview

The [Agent-to-Agent Commerce Infrastructure decision](../decisions/ADR-010-agent-commerce-infrastructure.md) defines the
product architecture and rollout. The [seller checkout guide](../integrations/ucp-sellers.md) covers the UCP pilot.

## Implemented

- `@xvois/shared`: typed `XvoisError`, URL policy (`assertUrlAllowed`, `isBlockedIp`), secret redaction, and the
  single package-version source (`XVOIS_VERSION` from the root `package.json`).
- `@xvois/compiler`:
  - `ingestion/fetch.ts`: HTML fetch with redirect re-validation, size, content-type, timeout limits,
    streaming `fetchImpl` body caps, external `AbortSignal` propagation, and a versioned user agent.
  - `ingestion/robots.ts`: robots.txt parser and policy; missing file means allow all.
  - `ingestion/crawl.ts`: bounded breadth-first crawl on one origin; skips disallowed paths.
  - `content/extract.ts`: Cheerio extraction (title, canonical, headings, text, forms, links, JSON-LD types,
    `service-desc` links) with Product/Service/Offer JSON-LD facts prepended to page text (8k char cap).
  - `discovery/discover.ts`: HTML/form/link analyzer with provenance, confidence, execution and verification strategy;
    emits `read_site_overview` for the start page plus `read_<slug>` for each crawled content page (skipping password/login
    and thin pages) and holds form actions back.
  - `discovery/site.ts`: optional discovery adapters for XVOIS manifest, A2A Agent Card, RFC 9727 API Catalog, experimental `/.well-known/ai`, sitemap, Schema.org, OpenAPI, and HTML.
  - `capability-ir/schema.ts`: Capability IR `0.2.0` with stable ids, provenance, confidence, execution reference, verification strategy, evidence, and status transitions.
  - `generator/generate.ts`: deterministic bundle in the Neuro SAN data model.
- `@xvois/trust`: schema validation, publish gate (non-low-risk capabilities need `owner` evidence), deterministic
  permission engine, argument validation, verification, domain verification (well-known file + DNS TXT),
  fingerprint-bound owner approval records, and owner confirmation transitions.
- `@xvois/protocol-adapters`: Open Agentic Web public files, manifest `xvois` metadata (`schemaVersion`,
  capability summaries, held-back list), MCP tools, A2A Agent Card + non-streaming JSON-RPC server/client,
  WebMCP descriptors + browser scaffold + runtime registration helper, local versioned bundle registry
  (content hashes, immutable snapshots, rollback), and structural validation.
- `@xvois/ai`: provider contract, model registry, budget ledger with kill switch, cross-process lock, and
  atomic `reserve` / `settleReservation` / `releaseReservation` flow. LLM-agnostic adapters: Gemini (lazy
  SDK load), DeepSeek, and a generic OpenAI-compatible Chat Completions provider (JSON-object mode plus
  Zod schema re-validation). `createProviderFromEnv` selects `deepseek`, `gemini`, or `openai-compatible`
  from `XVOIS_LLM_PROVIDER` / provider keys / `XVOIS_LLM_BASE_URL`; all adapters pass `AbortSignal`.
- `@xvois/runtime`: bundle loader, deterministic `invokeCapability` with `onAuthorized` hook and `AbortSignal`
  propagation to loaders/provider, execution event log, outcome verification.
- `@xvois/control-plane`: local action control plane with durable state in SQLite: workspace
  bootstrap with hashed owner/agent tokens, validated bundle install snapshots, domain verification records,
  owner-approved handler registration, per-capability policies (approval, consent TTL, max attempts, input
  limits), durable multi-step tasks, consents bound to handler/capability/policy/args, Ed25519 consent tokens sent to the handler,
  idempotent HTTP handler invocation with SSRF checks/timeout/response cap, signed receipts with redacted
  body previews, and an audit log. Exposed through `startControlServer`.
- `apps/cli`: `compile`, `check`, `serve` (browser runtime + `/api/*` + local A2A Agent Card and `POST /a2a`),
  `studio`, `control-plane`, `audit`, `invoke`, `mcp` (stdio, pagination, concurrent requests, cancellation,
  `--rate-limit` / `--rate-limit-window` / `--no-rate-limit`, `--approve`), `domain-token`, `verify-domain`,
  `owner-approve`, `registry publish|list|rollback`, `version`. Browser runtime and Studio harness use custom
  dropdowns, custom validation, no native alerts, bundled Poppins/Manrope fonts, and mobile-friendly layouts.
- `apps/web`: Next.js + TypeScript + Tailwind + shadcn-style component UI. Calls the Studio API through a
  server-side proxy route, renders an inspection sheet (published/held-back/adapters/runtime preview), uses
  a custom toast component, custom URL validation (no native browser bubbles), Poppins body + Manrope display
  fonts capped at semibold, and a mobile-first responsive layout. The `/actions` page is an Actions &
  approvals console over the control plane API with a custom consent dialog. In a production build, `/provider`,
  `/actions` and their proxy routes answer 404 unless `XVOIS_LOCAL_TOOLS=true`.
- The home page of `apps/web` runs the published `xvois_com` network in the visitor's browser
  (`apps/web/lib/agent`), with the visitor's own key for DeepSeek, Gemini, OpenAI, OpenRouter or Otari. The key
  stays in memory and goes only to that provider. The page asks the visitor before it contacts a partner site, and reads the partner's files
  as untrusted data. `apps/web/proxy.ts` sends a CSP whose `connect-src` lists only the site itself, these
  providers and the manifest's `allowed_peers`.
- Artifact emitters produce not only the Open Agentic Web files but also `llms.txt`, `mcp-tools.json`,
  `webmcp-tools.json`, `webmcp.js`, and `.well-known/agent-card.json`. `audit` scores deterministic
  agent-readiness signals for any public URL.
- `apps/cli/browser`: minimal vanilla JS runtime with custom dropdown controls (provider, model, and
  enum/boolean API arguments), BYOK DeepSeek or Gemini, page/read proxy calls, and custom status messages.

## Not implemented yet

Voice, cross-domain workflow, hosted multi-tenant Studio/control plane (PostgreSQL, object storage,
queue/worker, SSO/RBAC, billing, external SIEM audit export), payment/PSP integration or hosted checkout,
browser automation for sites without handlers, step-up 2FA for approvals, hosted MCP/A2A endpoints (only
local server surfaces exist), A2A streaming/push notifications, persisted A2A task storage, website change
detection, self-healing, a shared capability library, and benchmark.

## Discovery order

1. `robots.txt` and crawl access limits.
2. Native XVOIS manifest (`/capabilities.json`).
3. `.well-known`: A2A Agent Card, RFC 9727 API Catalog, experimental `/.well-known/ai`.
4. Sitemap from robots.txt or `/sitemap.xml`.
5. Schema.org JSON-LD.
6. HTML metadata, links, forms (automatic discovery).
7. OpenAPI from `service-desc` links or `/openapi.json`.

An adapter failure is recorded in `discovery.json` and never stops the other adapters.

## Planned deployment (from blueprint)

```text
Browser -> Studio (Next.js) -> API -> PostgreSQL/Supabase, object storage, queue -> worker
Worker: crawl, discover, compile, verify -> versioned agent bundle -> hosting or self-host
Runtime: voice/text, Living UI, permission enforcement, receipts
```

The local slipstream of that architecture exists today: Next.js Studio UI -> local Studio API -> compiler ->
local `.xvois-data` bundles/registry. The hosted API/DB/queue tier is future work.

## Decisions

- npm workspaces instead of pnpm + Turborepo because pnpm is not installed in the current environment.
- Compiler ingestion uses static parsers and deterministic tests; no page text is treated as instructions.
- Browser runtime is static vanilla JS with no build step. The Next.js app is the real Studio UI; the
  vanilla Studio page remains a local harness.
- Web fonts are bundled locally (`@fontsource` for Next; woff2 files in `apps/cli/browser/fonts` for the
  vanilla runtime) so the product does not depend on external font requests.
- `verified` keeps its meaning: schema and definition-level test passed. It is not proof of a live write action.
- Next.js builds use a small cross-platform wrapper (`scripts/web-cli.mjs`) that can load the WASM SWC
  fallback from `node_modules` on machines where native SWC is unavailable, and builds with webpack.
