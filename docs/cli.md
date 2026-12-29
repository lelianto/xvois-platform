# Command line tools

`xvois` turns a public website into typed capabilities and a bundle that follows the Open Agentic Web MVP profile 0.3. It runs on
your own computer and needs no account. The hosted site at [xvois.com](https://xvois.com) uses the same packages.

## Pipeline

```text
URL -> robots.txt -> discovery adapters (XVOIS manifest, A2A card, API catalog, /.well-known/ai,
       sitemap, Schema.org, HTML analyzer, OpenAPI)
    -> SSRF-guarded crawl -> content extraction
    -> Capability IR (Zod, provenance, confidence, execution and verification strategy)
    -> verification test -> publish gate (non-low-risk needs owner confirmation evidence)
    -> Open Agentic Web artifacts (manifest, network, links, capabilities, discovery,
       llms.txt, mcp-tools.json, webmcp-tools.json, webmcp.js, .well-known/agent-card.json)
    -> browser runtime (BYOK DeepSeek/Gemini), `xvois invoke`, MCP clients via `xvois mcp`, or A2A clients
       via POST /a2a on `xvois serve`
```

### Discovery adapters

Every adapter is optional. A failed or missing adapter is recorded in `discovery.json` and never stops
the other adapters.

| Source | Approach | Status |
| --- | --- | --- |
| `/.well-known/agent-card.json` (fallback `agent.json`) | A2A Agent Card skills, format 1.0 or 0.3 | Consumed, mapped to `a2a_skill` (held back) |
| `/.well-known/api-catalog` | RFC 9727 linkset `service-desc` | Consumed, leads to OpenAPI |
| `/.well-known/ai` | Experimental Internet-Draft | Presence probe only, never executable |
| OpenAPI (`service-desc` links or `/openapi.json`) | GET operations | Mapped to `api_read`; one public operation is published after a live probe |
| `/capabilities.json` | Native XVOIS bundle | Consumed directly |
| `robots.txt` + `sitemap.xml` | Access limits, sitemap URLs | Enforced in crawl + recorded |
| Schema.org JSON-LD | Structured data types | Recorded in discovery report and page data |
| HTML, links, forms | Automatic discovery | Deterministic candidates |

## Commands

```bash
# Try it on a local fixture site (loopback must be explicitly allowed)
node scripts/serve_fixture.mjs        # terminal 1
npm run xvois -- compile http://127.0.0.1:8080/ --allow-loopback --out out/hotel
npm run xvois -- check out/hotel

# Serve the bundle with the minimal browser runtime + local A2A endpoint
npm run xvois -- serve out/hotel --allow-loopback
# Open http://127.0.0.1:4173/ and choose DeepSeek or Gemini, then enter your own API key there.
# A2A Agent Card: GET http://127.0.0.1:4173/.well-known/agent-card.json
# A2A 1.0 JSON-RPC: POST http://127.0.0.1:4173/a2a with the header A2A-Version: 1.0
# A2A read_page calls use server-side provider env keys (e.g. DEEPSEEK_API_KEY) when set.

# Or use the local Studio UI (vanilla harness)
npm run xvois -- studio --allow-loopback
# Open http://127.0.0.1:4173/, enter a public URL, then use the embedded runtime.

# Or use the Next.js Studio UI (calls the local Studio API through a server-side proxy)
npm run xvois -- studio --allow-loopback     # terminal 1
npm run web                                 # terminal 2
# Open http://localhost:3000/ (override the Studio URL with XVOIS_STUDIO_URL)

# Audit agent readiness of a public URL
npm run xvois -- audit https://shop.example --json

# Compile while selecting a specific public OpenAPI operation
npm run xvois -- compile https://shop.example --api-operation OPERATION_ID --out out/shop.example

# Invoke one read capability from the terminal (uses DEEPSEEK_API_KEY or GOOGLE_AI_STUDIO_API_KEY from the environment)
# Provider auto-detects DeepSeek first; set XVOIS_LLM_PROVIDER=gemini|deepseek|openai-compatible to choose explicitly.
npm run xvois -- invoke out/hotel read_site_overview --args '{"topic":"room prices"}' --grant site:read --allow-loopback

# Serve the same bundle to MCP clients over stdio (published read capabilities only)
npm run xvois -- mcp out/hotel --grant site:read --allow-loopback
npm run xvois -- mcp out/hotel --grant site:read --rate-limit 60 --rate-limit-window 60
npm run xvois -- mcp out/hotel --grant site:read --no-rate-limit

# Domain verification and owner approval
npm run xvois -- domain-token https://example.com --method well-known
npm run xvois -- verify-domain https://example.com --token <token> --domain-out out/domain-record.json
npm run xvois -- owner-approve out/bundle submit_form_1 --owner "Ada" --domain-record out/domain-record.json --require-approval --approval-out out/approval.json

# Local versioned registry
npm run xvois -- registry publish out/hotel --registry .xvois-data/registry --version 1.0.0
npm run xvois -- registry list --registry .xvois-data/registry
npm run xvois -- registry rollback hotel_example 1.0.0 --registry .xvois-data/registry

# Local action control plane (owner handler registry, consent, idempotent runner)
npm run xvois -- control-plane --data-dir .xvois-data --port 4174
# First start prints a workspace id plus owner and agent bearer tokens once.
# API: POST /api/bundles, POST /api/domains/verify, POST /api/handlers,
#      PUT /api/policies/:capabilityId, GET /api/actions, POST /api/tasks,
#      GET /api/consents?status=pending, POST /api/consents/:id/approve|deny, GET /api/audit,
#      GET /api/signing-keys (public key for checking consent tokens)
# Web approvals UI: npm run web, then open http://localhost:3000/actions and paste a token.
# Override the control plane URL for Next.js with XVOIS_CONTROL_PLANE_URL (default http://127.0.0.1:4174).
```

## Conversion levels (explicit boundaries)

1. **Public URL companion** — read-only capabilities from public pages; the browser runtime, `xvois serve`, and
   `xvois invoke` can run `read_page` and `api_read` capabilities (checked GET, no model call). Every crawled
   content page (linked or sitemap-seeded) becomes its own `read_<slug>` capability (for example
   `read_pricing`), skipping login/password pages and pages with too little readable text; JSON-LD
   Product/Service/Offer facts are prepended to page text. At most one public OpenAPI
   operation per site is published. The visitor's model key stays in the browser and is sent directly to
   DeepSeek (`https://api.deepseek.com`) or Gemini (`https://generativelanguage.googleapis.com`), whichever
   provider they choose; it is never sent to the XVOIS server. Server-side calls use `XVOIS_LLM_PROVIDER` with
   `DEEPSEEK_API_KEY` / `GOOGLE_AI_STUDIO_API_KEY`, or `XVOIS_LLM_BASE_URL` + `XVOIS_LLM_API_KEY` for any
   OpenAI-compatible endpoint.
2. **Owner-enabled native capabilities** — domain ownership can be verified with a well-known file or DNS
   TXT record, and an owner can confirm a capability in a bundle with a fingerprint-bound approval record.
   Non-low-risk capabilities need owner evidence in the publish gate. The local control plane adds an
   owner-registered HTTP handler for a write capability: registration requires a verified handler domain,
   a fingerprint-bound owner approval, and an explicit method/URL. Tasks run handlers only after owner
   consent (unless the owner explicitly disables approval for a low-risk action), send the handler an
   Ed25519 consent token bound to the handler, capability, policy, arguments and expiry, use an idempotency
   key per step, and store a signed receipt with the real HTTP status/body preview. Sellers check the token as
   described in [docs/architecture/consent-tokens.md](architecture/consent-tokens.md). Browser automation and payment flows are still not implemented;
3. **Connected APIs / MCP / WebMCP / A2A** — `xvois mcp` exposes published `read_page` and `api_read`
   capabilities over stdio with pagination, concurrent request handling, cancellation, and configurable
   per-tool rate limits. `webmcp.js` and `webmcp-tools.json` are emitted for sites; `createWebMcpRuntime`
   registers low-risk read tools into a model context. `xvois serve` exposes a public Agent Card and a
   non-streaming A2A 1.0 JSON-RPC endpoint over published read skills. A2A skills and restricted OpenAPI
   operations discovered from third parties are still held back.

## Known limitations

- The runtime runs only `read_page` and `api_read`. `navigate`, `site_action`, and `a2a_skill` are rejected.
- The BYOK runtime of `xvois serve` supports DeepSeek (`deepseek-flash`, `deepseek-v4-pro`) and Gemini
  (`gemini-3.8-flash`, `gemini-3.5-flash-lite`). The home page of `apps/web` also supports OpenAI, OpenRouter and
  Otari, listed in `apps/web/lib/agent/providers.ts`, and any model name of these three. A visitor cannot enter an
  address of their own, because the CSP `connect-src` lists every address a key can go to. OpenAI-compatible custom
  endpoints are supported server-side via env.
- LLM pricing in `MODEL_REGISTRY` is an estimate for budget metering only; verify provider pricing
  separately. Unknown custom model names estimate at $0 unless added to the registry.
- `api_read` runs only for the one public OpenAPI operation verified during compile.
- Multi-page `read_page` capabilities exist only for pages actually fetched by the bounded crawl
  (`--max-pages` / `--max-depth`) and with enough static readable text; JavaScript-rendered pricing or
  product content still needs a future headless-browser adapter. The `navigate` kind (`open_site_page`)
  remains non-executable in the runtime for now.
- `xvois mcp` is a local stdio server, not a hosted endpoint. `tools/list` paginates (default page size 50,
  configurable per session in code; capped at 100), `notifications/cancelled` aborts in-flight calls, and
  requests are handled concurrently. Rate limits default to 120 calls/minute per tool and can be changed
  with `--rate-limit`, `--rate-limit-window`, or `--no-rate-limit`. Supported protocol versions live in
  one sorted list and must be updated when the MCP specification publishes a new revision.
- A2A support is version 1.0 only, over JSON-RPC: `SendMessage`, `GetTask`, and `CancelTask`. The older
  `message/send` and `tasks/*` methods are gone. `ListTasks`, streaming, push notifications, and persisted
  task storage are not implemented; `xvois serve` keeps the newest 200 tasks in process memory. Skills
  finish within the request, so `CancelTask` always answers that the task already ended.
- The card inside a bundle names `/a2a` on the site itself. If the site does not host that endpoint, do
  not publish `.well-known/agent-card.json`. `xvois serve` builds its own card with the address the
  caller used, always as `http://`, so it does not yet work behind an HTTPS proxy.
- WebMCP support emits a browser scaffold and a typed runtime helper. The vanilla XVOIS runtime page does
  not automatically register itself into `navigator.modelContext`; a site owner must supply handlers (or
  call `createWebMcpRuntime` with an executor).
- Owner approvals are local JSON records bound to a capability fingerprint, domain, version, and expiry.
  They are not cryptographically signed by an external identity. `--approve` on `xvois mcp` now matters for
  published capabilities whose permissions require approval (for example after `owner-approve
  --require-approval`).
- The registry is a local filesystem store under `.xvois-data/registry` with immutable content-hashed
  snapshots, an index pointer, and rollback. The control plane stores its state in SQLite under `--data-dir`
  (`control-plane.db`, needs Node 22.13 or newer) and hashes workspace bearer tokens at rest. Signing keys are in
  `control-plane-keys.json`: back it up and keep it private, or set `XVOIS_CONTROL_PLANE_MASTER_KEY` instead. An
  older `control-plane.json` is imported once and kept as `control-plane.json.bak`. There is no remote
  registry, PostgreSQL, object storage, queue/worker, or multi-tenant storage.
- Write actions run only through owner-registered HTTP handlers (GET/POST/PUT/PATCH/DELETE) with consent
  tokens, per-step idempotency, bounded response reads, SSRF checks, and receipt/audit records. Handler
  credentials are read from server env vars by name (`authEnv`), never stored in the state file. There is
  no headless browser automation, no payment/PSP integration, no step-up 2FA, and consent decisions rely on
  the workspace owner bearer token rather than an external identity provider.
