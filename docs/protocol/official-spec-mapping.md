# Open Agentic Web MVP profile mapping

Source: `cognizant-ai-labs/agentic-web` — `docs/worldwide_agentic_web_mvp_spec.md` (MVP Profile 0.3,
18 November 2026) and the skill scripts in `skills/agentify-website/scripts/`. No official validator
was published when this was written; `xvois check` validates structure only.

| Requirement (spec section) | Implementation | Test / evidence | Status |
| --- | --- | --- | --- |
| Data-only resolved network in Neuro SAN model (§2.1, §2.2) | `packages/protocol-adapters/src/oaw.ts` `buildNetworkDefinition` | `packages/protocol-adapters/test/oaw.test.ts` | Implemented (structural) |
| Manifest with `name`, `front_man`, `hocon` (§3.3) | `buildManifest` in `oaw.ts` | `oaw.test.ts` | Implemented |
| `links.json` link map, version 1 (§3.3) | `buildOawArtifacts` | `oaw.test.ts` | Implemented |
| Optional `.well-known/nsdeploy/` discovery metadata (§3.3) | `buildOawArtifacts` writes `site.json` | artifact snapshot | Implemented (optional) |
| Tool input schemas in JSON Schema (§2.1) | `buildNetworkDefinition` function parameters | `oaw.test.ts` | Implemented |
| Site actions with name, schema, effect, handler (§3.1) | IR `site_action`; discovery holds forms back | `pipeline.test.ts` | Partial: no JS handler registry yet |
| Bound execution (depth, pages, time) (§3.1) | `crawlSite`, `safeFetchHtml`, `robots.ts` limits | `compiler.test.ts`, `discovery.test.ts` | Implemented for compile step |
| CORS on public files (§3.3) | Not in this repo; hosting concern (`xvois serve` is same-origin only) | — | Missing (hosting) |
| Browser runtime execution (§3) | Minimal reference runtime: `apps/cli/browser/runtime.js`, `xvois serve`, `@xvois/runtime` | `packages/runtime/test/runtime.test.ts`; manual serve check | Partial: `read_page` only |
| BYOK / pluggable inference (§4) | Browser runtime lets the visitor choose DeepSeek or Gemini and enter their own key (CORS-verified direct calls); `@xvois/ai` provider contract + DeepSeek/OpenAI-compatible/Gemini adapters + env factory with budget | `runtime.test.ts` (mock provider), `packages/ai/test/providers.test.ts`, `apps/cli/test/browser-runtime.test.ts` | Implemented: browser DeepSeek/Gemini BYOK; server DeepSeek/Gemini/OpenAI-compatible |
| Consent before third-party contact (§3.2, §5) | No peer linking yet | — | Missing (Phase 2+) |
| Private context (`sly_data`) deny-by-default (§5) | No private context exists yet | — | Not applicable yet |
| Cross-cutting security (§5) | SSRF guard, robots.txt, page proxy allowlist, redaction, permission engine, publish gate | shared/compiler/runtime/trust tests | Implemented for compile and read path |
| Two-agent network + peer loading (§6) | No | — | Missing |

## XVOIS bundle extensions (not part of the official spec)

- `capabilities.json` carries the full Capability IR with provenance, confidence, permissions, execution
  and verification strategy.
- `discovery.json` records every adapter probe (status, detail, findings) for source provenance.
- Manifest `xvois.schemaVersion` is `0.2.0`; capability `irVersion` is `0.2.0`.
- `verified` means schema validation and a definition-level test passed. It is not proof that a write
  action ran on the live site.
- `webmcp-tools.json` and `webmcp.js` emit low-risk read tools for browser WebMCP (`document.modelContext`
  / `navigator.modelContext`), with `exposedTo`, argument objects, and `AbortSignal` cancellation.
- `owner-approvals.json` (written by `xvois owner-approve`) stores domain-verified, fingerprint-bound owner
  approvals; non-low-risk capabilities also require `owner` evidence in the publish gate.
- The local bundle registry (`.xvois-data/registry`) stores immutable snapshots with SHA-256 content hashes,
  a current pointer, and rollback.
- A2A support is version 1.0 over JSON-RPC, tested with the official `@a2a-js/sdk` 1.3.0 in both directions:

  | A2A 1.0 | XVOIS |
  | --- | --- |
  | Agent Card | `/.well-known/agent-card.json` with `supportedInterfaces` (`JSONRPC`, `1.0`) |
  | `SendMessage` | One `application/json` data part with an `action`. Returns a task or a message |
  | `GetTask`, `CancelTask` | Supported |
  | `A2A-Version` header | Required, `1.0`. Anything else gets `-32009` |
  | `ListTasks`, streaming, extended card | `-32004` |
  | Push notifications | `-32003` |
  | Wrong content type | `-32005`, with HTTP 415 when the request header is wrong |
  | Repeated `messageId` | Returns the first task. Other content under the same id gets `-32602` |

  On `xvois serve`, the action is a skill id: `{ "action": "<skill id>", "arguments": { ... } }`. The commerce
  actions are in section 6 of `docs/architecture/commerce-contracts.md`. The server does not wait for a seller:
  `place_order` returns the task at once, whatever `returnImmediately` says.
- Discovery reads A2A Agent Cards in the 1.0 and the 0.3 format. The XVOIS client calls 1.0 endpoints only,
  and refuses a card whose endpoint is on another origin.
- MCP stdio hardening: `tools/list` pagination with opaque cursors, concurrent request handling,
  `notifications/cancelled` via `AbortSignal`, configurable per-tool rate limits, and a single version
  source from the root `package.json`.

## Discovery files of xvois.com

These describe the platform itself. `apps/web/lib/server/discovery.ts`, `llms.ts` and `openapi.ts` build them from the code
that answers, and `apps/web/test/server/discovery.test.ts` checks that every address in them exists.

| File | Format | Notes |
| --- | --- | --- |
| `/.well-known/ai-catalog.json` | AI Catalog 0.9 (release candidate) | Both MCP servers, the A2A agent and every live seller |
| `/.well-known/api-catalog` | RFC 9727 linkset | `service-desc` points only to OpenAPI. The cards are `service-meta` |
| `/openapi.json` | OpenAPI 3.1.1 | Written from the zod schemas of the routes |
| `/mcp/server-card`, `/mcp/sellers/server-card` | MCP Server Card, SEP-2127 | The name is the same as `serverInfo.name` |
| `/.well-known/mcp/server-card.json` | The same card at an older address | The card for buyers |
| `/.well-known/agent-skills/index.json` | Agent Skills discovery 0.2.0 (draft) | One skill, with the SHA-256 of its bytes |
| `/llms.txt`, `/llms-full.txt` | llmstxt.org | |
| `/.well-known/security.txt` | RFC 9116 | `support@xvois.com`, valid for 180 days from each day |

Left out, because each would promise something that XVOIS does not have: `openid-configuration` (XVOIS gives access tokens, no
identity), `change-password` (there are no passwords) and `did.json`. `ai-plugin.json` and `agent.json` are obsolete.

Do not claim conformance to the challenge beyond the rows marked implemented and tested.
