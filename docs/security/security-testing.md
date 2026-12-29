# Security testing and fuzzing


## Repeatable fuzz suite

All fuzz tests are deterministic (seeded PRNG, no network) and run in `npm test` / CI:

| File | Surface | What it asserts |
| --- | --- | --- |
| `packages/shared/test/fuzz.test.ts` | URL policy, IP blocking, secret redaction | `isBlockedIp` is total on randomized address strings; known loopback/private/metadata targets stay blocked; randomized URLs fail only with typed `XvoisError`s; secret-shaped tokens are redacted. |
| `packages/trust/test/fuzz.test.ts` | JSON Schema argument validation, regex safety | `validateArguments`, `validateArgumentConstraints`, and `isSafeRegex` never throw on hostile/randomized schemas and values; long patterns are rejected. |
| `packages/compiler/test/fuzz-extract.test.ts` | HTML extraction | Malformed, deeply mixed, and adversarial HTML-like documents never throw and produce bounded output. |
| `apps/cli/test/fuzz-mcp.test.ts` | MCP JSON-RPC surface | Randomized messages (including bad `jsonrpc`, ids, methods, params, notifications) always yield `undefined` or a structurally valid JSON-RPC response and never throw. |
| `packages/ai/test/providers.test.ts` | DeepSeek/OpenAI-compatible adapters + env selection | Request shape, bearer auth, JSON schema guidance, budget reserve/settle/release, error redaction, cancellation, provider selection precedence. |
| `apps/cli/test/browser-runtime.test.ts` | Vanilla browser runtime DOM | Custom dropdown keyboard/mouse behavior, DeepSeek direct BYOK request, Gemini fallback path, argument handling without native `<select>`. |

Targeted adversarial regression tests cover streaming response caps, SSRF pinning, oversized MCP lines,
budget reservations across processes, cancellation/concurrency, owner approval tampering, registry snapshot
tampering, and A2A malformed requests.

## Accounts, agents that act for people, and published sites

| File | What it asserts |
| --- | --- |
| `packages/identity/test/*` | Codes, sessions, Google and passkeys: wrong, used, old and foreign proofs, races, limits, and hashes in the store. |
| `packages/identity/test/delegation/*` | Client documents, PKCE, single-use codes, refresh token reuse, narrowed rights, wrong resource, revocation. |
| `packages/onboarding/test/*` | One owner per domain, approval, publishing, daily job, reports, and limits of the website reader. |
| `apps/web/test/server/*` | Routes: origin, session, step-up, error format, OAuth, MCP, health, start-up checks, shared model budget. |
| `apps/web/e2e/owner-journey.test.ts` | The whole way in Chrome against the production build, on SQLite and on the Firestore emulator. |

CI runs all of them on every pull request.

## Residual risks (honest status)

- This is an automated suite, not an external penetration test or audit. It complements, but does not
  replace, a formal assessment and live red-team exercise.
- `npm audit` reports advisories in the HTML parsers under `cheerio`, see the [threat model](threat-model.md#residual-risks): `cheerio` → `css-select`/`cheerio-select`.
  XVOIS only supplies static selectors to cheerio, not user-controlled selector input. Forcing
  `css-what@8.1.0` through npm overrides did not resolve cleanly with this lockfile/workspace setup; it
  remains tracked. Revisit when cheerio publishes an upgrade path.
- Teams, SSO and billing do not exist.
- The A2A task store is in-memory and the A2A subset is non-streaming; the A2A endpoint shares the same
  origin/auth-token protection as `/api/*` on `xvois serve`.
- Owner approvals are JSON records with a capability fingerprint and verified-domain binding, not
  externally signed credentials.
