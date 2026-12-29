# Threat model

## Website ingestion / SSRF

- Only `http:` and `https:` URLs; URLs with embedded credentials are rejected.
- Loopback, private, link-local, metadata (`169.254.169.254`), CGNAT, documentation, multicast and
  reserved IPv4/IPv6 ranges are blocked, including IPv4-mapped IPv6 addresses.
- DNS results are checked before each fetch and the validated address is pinned into the socket lookup; redirects are re-validated and re-pinned on every hop.
- Every discovery adapter uses the same SSRF-guarded fetch. Discovery adapters only read same-origin links.
- `robots.txt` is honoured by the crawler. Disallowed pages are skipped. A disallowed start URL fails with `BLOCKED_BY_ROBOTS`.
- A manual preview creates an empty draft without crawling. It shares the public preview rate limits and requires domain proof and owner approval before it can be published.
- Limits: redirects (3, adapters 2), response size (2 MB; adapters 1 MB), timeout (15 s), pages (default 5, max via CLI 20), depth (default 2).
- The custom `fetchImpl` path accepts a streaming body and now enforces the byte cap chunk-by-chunk while keeping the timeout active through body read; a declared oversized `content-length` is rejected before reading.
- `--allow-loopback` is for local development only. Do not use it in production.

## Prompt injection and untrusted content

- Page content is stored as data (`ExtractedPage` / page proxy JSON) and never executed.
- Discovery is deterministic heuristics; no page text is treated as instructions.
- The runtime system prompt says page text is untrusted data and must not be followed as instructions.
- `read_page` answers must include a supporting quote that is checked against the loaded page text; mismatches fail with `OUTCOME_UNVERIFIED`.
- Browser and Studio UIs render untrusted values with `textContent` / React escaping, never `innerHTML`.
- Model output is checked against a schema before display.

## Execution

- Permissions are checked by `evaluatePermission` in trusted code, not by a model.
- The runtime checks, in order: capability is published, invocation kind is supported, arguments match the schema, scopes are granted, approval is satisfied.
- A deterministic `onAuthorized` hook runs after argument and permission checks but before any loader or model call; MCP uses it for rate limiting so invalid or denied calls do not consume quota.
- Held-back capabilities are not callable. They fail with `CAPABILITY_NOT_FOUND`.
- The browser runtime grants only scope `site:read` and runs only low-risk capabilities that need no approval.
- The `/api/page` proxy accepts only URLs declared by published capabilities in the served bundle. Any other URL returns HTTP 403.
- The `/api/read` proxy accepts only URLs declared by published `api_read` capabilities. Query arguments are validated against the capability input schema and only declared query parameters are forwarded.
- Local `serve`/`studio` enforce a fixed-window per-IP rate limit, reject cross-origin `/api/*` and `/a2a` requests (including DNS-rebinding Host/Origin pairs), bound request body size and server timeouts, log redacted request metadata with request IDs, and send CORS headers only for public bundle files.
- Non-loopback binds require an auth token (`--auth-token` or `XVOIS_AUTH_TOKEN`); `/api/*` and `/a2a` then require `Authorization: Bearer` or `x-xvois-token` and fail closed with 401.
- Runtime and Studio HTML send CSP and permissions-policy headers; Studio rejects framing with `frame-ancestors 'none'`.
- Studio allows only one compile at a time by default and returns 429 `COMPILE_BUSY` for concurrent requests.
- Argument validation enforces OpenAPI numeric/string constraints (`minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`, `minLength`, `maxLength`, `pattern` with safe-regex filtering).
- Form actions are medium risk, require approval, and are held back from publishing until verified. Non-low-risk capabilities also need `owner` evidence in the publish gate.
- Discovery only exposes `read_page` capabilities for crawled pages with enough static readable text and
  no password form (login/account pages are skipped). JSON-LD Product/Offer pricing facts are treated as
  untrusted data and prepended to page text for grounding; the model still verifies quote and source URL.
- Login forms with password fields are never turned into capabilities.
- Payments: no card data, OTP, or password is requested from or sent to the model. XVOIS takes no payment: the buyer pays at the seller.

## MCP and A2A local endpoints

- MCP `tools/list` is paginated (default 50, capped at 100); cursors are opaque base64url offsets validated against the tool count. Invalid cursors return JSON-RPC `-32602`.
- MCP requests are handled concurrently; `notifications/cancelled` aborts the matching in-flight request and suppresses its response. Cancellation propagates through `AbortSignal` to loaders and the model provider.
- MCP rate limiting is charged only after argument validation and permission checks pass. Defaults to 120 calls/minute per tool; CLI flags can raise, lower, or disable it.
- MCP messages are capped at 1 MB without buffering an oversized line whole; diagnostics go to stderr.
- The MCP server version is read from the root `package.json` single source; supported protocol versions live in one sorted list (`MCP_PROTOCOL_VERSIONS`) and the latest is negotiated for unknown clients.
- `xvois serve` exposes `GET /.well-known/agent-card.json` (public CORS) and `POST /a2a` (JSON-RPC). `/a2a` shares origin/auth-token checks with `/api/*`, caps request bodies at 64 KB, and invokes only published runnable read skills with configured scopes (default `site:read`) and `userConfirmed` default false.
- The A2A task store is in memory and the subset is non-streaming; malformed JSON-RPC and unknown/held-back skills return JSON-RPC errors. A2A client transport errors map to typed `A2A_ERROR` failures.

## The agent on the home page

- It runs in the visitor's browser with the visitor's own model key (see "Secrets and privacy"). Tools are marked `read` or
  `irreversible` in `agent-manifest.json`.
- `request_deal` is irreversible. The page opens a dialog with the seller, offer, quantity and payment before anything is sent. The
  visitor types the contact there, so neither the model nor a text that fools the model can choose it. After a "no", the tool is
  closed for the rest of the answer.
- The model gets no secret address of a deal. The page builds the link itself, always on this site, so the answer of a seller
  cannot lead the visitor elsewhere.
- Answers of sellers are data. A hostile seller can still write a misleading text, and the model can repeat it. The price that counts
  is the signed one on the page of the deal.
- `/demo/deal` is an example in the browser. It sends nothing, and its key is made for one signature and dropped.

## Deals

- Agents of other companies can price a deal, ask for one and read it. They cannot agree: no A2A action does that, and the answer says a person has to open `dealUrl`. Whoever holds that address can agree, so an agent that opens it acts for its person.
- `request_deal` counts against the same limits per address and per seller as the page, because both use one service.
- `get_deal` opens a deal only at the agent of its own seller, and a wrong token gets the same answer as a missing deal.
- A payment link is typed by the owner, passes `readBuyLink`, and is checked again before it becomes a button. XVOIS cannot see which total it asks for, so the page names the agreed total next to it.
- The buyer sees the link only while the agent is live and the same account still proves the domain, so a new owner of a domain never inherits a payment of the old one, and the other way round.

## Owner approval, domain verification, and registry

- Domain verification supports a well-known text file (`/.well-known/xvois-domain-verification.txt`, content `xvois-domain-verification=<token>`) and a DNS TXT challenge (`_xvois-challenge.<domain>`, value `xvois-verification=<token>`). Tokens are 16–128 characters and records store only a SHA-256 token hash.
- A token is public once it is in DNS, so a service never accepts one from a request. `SiteClaims` creates a token per account and domain, and the control plane derives one per workspace. The terminal command still takes a token, because there the person who runs it is the only account.
- The file is read over https on port 443 only, without redirects. DNS is asked at two companies that check DNSSEC, and both must agree. Other ports, IP addresses and public suffixes such as `co.id` are refused.
- `SiteClaims` also takes one line in the head of the home page: `<meta name="xvois-domain-verification" content="<token>">` (`checkTagProof`, `headMetaValues`). It is text and not a script, so XVOIS runs nothing on the website of an owner. The rules:
  - Only the real head of the home page counts. Reading stops at the first thing that ends the head, so text from visitors is never a proof. Comments, scripts, titles and templates do not count either.
  - A copied line is worth nothing: the token belongs to one account and one domain.
  - The page is read over https on port 443. A redirect may stay on the same host only. The line proves that one host, not `www` or other names.
  - Somebody who may change the head of the home page can prove the domain. This is the same power as placing the file, and less than DNS.
- An open setup page looks for the proof by itself, at most 60 times an hour for each account and domain. A look changes no owner. Only `verify` does, with all of its checks. A look that finds nothing is not written into the log of the account.
- `SiteClaims` keeps one owner per domain. A domain moves only when the proof of the earlier owner is gone, which only the person who controls the domain can cause. An outage never counts as gone. Each move starts a new epoch, so earlier approvals can be refused.
- Owner approvals bind capability id, capability version, stable capability fingerprint (excluding mutable status/evidence), site domain, owner, approval time, optional expiry, and the `requiresApproval` decision. Verification rejects tampering, wrong domain, future timestamps, and expiry.
- `owner-approve` validates everything before writing; a failed approval leaves bundle files untouched. `owner-approvals.json` stores the records; `owner-approve --require-approval` marks permissions as approval-required so MCP requires `--approve`.
- The local registry stores immutable snapshots under content-addressed hashes (`sha256` over sorted file keys and contents). Republishing an identical version is idempotent; conflicting content for an existing version fails with `REGISTRY_VERSION_CONFLICT`. Loading verifies the snapshot hash and rejects tampering; rollback only moves the current pointer.
- Neither owner approvals nor registry metadata are externally signed credentials.

## Action consent

- A consent covers one handler (id, method, URL, headers without secret values), one capability fingerprint, one policy and one arguments hash. Any difference at approval cancels it. The owner approval is checked again before every step.
- The handler receives an Ed25519 token (`x-xvois-consent`) that it can check with a pinned public key. Handler registrations cannot set `x-xvois-*` headers.
- The token is a proof, not a one-time password. Workspace members can read it on the receipt until it expires, so handlers must deduplicate by `idempotency-key`.
- The audit actor is always the role and id of the authenticated token. Names sent by callers are stored as unverified `onBehalfOf`.
- Signing keys are not in the state database. On Windows the key file's access list is reduced to the current user; elsewhere it has mode 600. Anyone who can read that file, or the master key variable, can sign consents.
- `control-plane.json.bak`, left by the import of an older state, still contains the old signing secret. That secret is no longer used. Delete the file when you no longer need the backup.
- Static handler `headers` are stored in the state database as given and returned to workspace members. Put credentials in `authEnv`.

## WebMCP scaffold

- `webmcp-tools.json` and `webmcp.js` expose only published low-risk read capabilities without approval requirements.
- The emitted scaffold escapes `<`, line separator, and paragraph separator characters so descriptors cannot break out of an inline script context; it registers through `registerTool` and passes `AbortSignal` through `options.signal`.
- `createWebMcpRuntime` validates argument objects, checks cancellation before and after execution, and supports disposal via both returned disposers and `unregisterTool`.

## Secrets and privacy

- `.env.example` lists names only. `redactSecrets` / `redactText` redact secret-looking keys and values, including Google, OpenAI/Stripe, GitHub, AWS, Slack, JWT and bearer patterns.
- Browser runtime BYOK: the selected provider key (DeepSeek or Gemini) is read from a password input, kept only in the tab, and sent only to that provider (`https://api.deepseek.com/chat/completions` as a bearer header, or `generativelanguage.googleapis.com` in the `x-goog-api-key` header). It is not stored, not logged, and not sent to the XVOIS server (`xvois serve` has no API key route). CSP `connect-src` allows only `'self'` and those two provider origins. Error messages are redacted for both `AIza...` and `sk-...` key shapes.
- Home page BYOK (`apps/web/lib/agent/providers.ts`): the visitor can use DeepSeek, Gemini, OpenAI, OpenRouter or Otari. The key is kept in memory only and sent only as a header to the chosen provider. A key whose prefix belongs to another provider is refused before it is sent, and an Otari EU key goes only to the EU address. CSP `connect-src` comes from the same list (`MODEL_ORIGINS`). OpenRouter and Otari are routers: they also pass the conversation, not the key, to the company that runs the chosen model.
- Server-side model calls (`xvois invoke`, `xvois mcp`, A2A on `xvois serve`) use the LLM provider selected from the environment by `createProviderFromEnv` (DeepSeek, Gemini, or an OpenAI-compatible base URL). Provider errors are redacted before surfacing, and every call goes through `BudgetLedger`: `AI_DISABLED` kill switch, `AI_HARD_STOP_USD` stop, atomic writes, a cross-process lock, and `reserve`/`settleReservation`/`releaseReservation` so concurrent processes cannot both pass the budget check and overspend. Stale reservations expire. Pricing entries are estimates; unknown custom model names estimate at $0 unless added to the registry.
- The Next.js UI proxy keeps the optional Studio token server-side in the forwarded bearer header and never places it in the request body; the token input is not persisted.
- Voice: the browser turns speech into text, or streams it to Gemini Live through the server. XVOIS stores no audio and no transcript.
- The page `/privacy` says what is kept, why and for how long.

## Accounts and sign-in

Decision: [ADR-008](../decisions/ADR-008-identity-and-delegation.md). Attack, then what stops it:

- **Guessing a code**: 6 digits, 10 minutes, 5 tries, bound to the browser that asked. At most 15 codes a day for one address, so at most 75 guesses out of a million.
- **Finding out who has an account**: asking for a code gives the same answer for every address.
- **Taking over an account with Google**: a Google account joins an existing one only when Google is the authority for the address, or after a code to that address. State, nonce and PKCE bind the answer to the browser that started.
- **A stolen database**: sessions, codes, tokens and secrets are stored as hashes. Codes and addresses in limits also need `XVOIS_AUTH_SECRET`.
- **A request from another website**: every change checks the origin, and cookies are `__Host-`, `HttpOnly`, `Secure` and `SameSite=Lax`.
- **A stolen session**: deleting, adding a passkey and giving access need a code or a passkey from the last 10 minutes. Sessions end after 14 days without use, or 60 days. The person can see and end them.
- **Sending people away**: `next` is accepted only as a path of this site.

## Assistants and agents that act for a person

- An agent never uses the session of a person. It has its own token for one address, some sites and some of three rights: read, refresh, pause.
- It can never approve content, publish, prove or remove a site, change the account, or give access to others. `authorize()` in `packages/identity/src/policy.ts` is the only place that decides.
- A code works once, and a second use ends the grant. A refresh token changes with every use, and an old one ends the grant after 30 seconds of tolerance for lost answers.
- The answer goes only to an address that the assistant published. Until client and address are checked, nothing is sent anywhere.
- The person sees the host of the assistant, not only the name it gives itself, because nobody checks that name.
- Client documents are read with the same guard as websites: public addresses only, no redirects, 5 KB, 5 seconds. The error never says what happened on the network.

## Published sites

- **A page made to freeze the server**: a website is read in a thread of its own (`packages/onboarding/src/isolated-reader.ts`), without any secret of the server. A page that keeps the thread busy for 10 seconds, or needs more than 192 MB, ends only that thread. Before this, one request without an account and a page of 1 MB with nested tags stopped the whole server for more than 25 seconds.
- An agent says only what the owner approved, and only while the website still says it. A changed price stops at once at the next check, not at the end of the approval.
- **A buy link to a bad place** (`packages/onboarding/src/buy-links.ts`): only `https` addresses of public names, WhatsApp numbers and single email addresses. No scripts, IP addresses, ports, or names and passwords in front of the host. Only a person can save one, it has its own approval, and it stops as soon as the proof of the domain is gone. XVOIS does not check the page behind it, and an owner can still link to a dishonest one. The button names the website, number or email address it leads to, checks the address again before it becomes a link, and says that the seller and not XVOIS sells.
- **A proposed buy link** (`packages/onboarding/src/found-links.ts`): the address and the text of the link come from the website, so both are untrusted. Each address passes the same check as a typed one. A proposal is shown only to the owner, and buyers see it only after the owner saves it. It is filled in only the first time and only when it leads to the domain of the owner, to an email address there, or to a WhatsApp number on the page. Of the email addresses, only those with a name for sales or general questions count. Any other website or email domain is only offered, with a warning. What stays: a website that was broken into can propose a bad number or address, and an owner can approve it without looking.
- **A changed description behind an approved price**: the description has its own fingerprint. When the website changes it, buyers see the price without it until the owner approves the new text.
- **False numbers for the owner** (`packages/onboarding/src/results.ts`): anybody can ask the agent or report a click, so the numbers are a guide and not proof. Clicks need the origin of XVOIS and are limited for each visitor and each site. Whether a page or another agent asked follows from the `Origin` header, which a program can fake. Only numbers are stored, for 90 days: no question, no address, nothing about a visitor. Limits use a hash of the address, like the other limits. Only the person who owns the site can read them, not their assistants. A slow or broken store holds an answer up for at most 0.3 seconds for each number.
- **Approving without looking** (`content-form.tsx`): the first time, everything that can be approved is ticked, and every price and page excerpt stands above the button "Approve and go live". Each approval is bound to a fingerprint of the full text, so a text that changed after it was shown is refused. After the first approval nothing is ticked for the owner any more: a changed or new price always starts unticked. What stays: an owner can press the button without reading, and an excerpt is not the whole page.
- Quotes stop as soon as the proof of the domain is gone. The key changes when a domain moves to another account.
- Names that mix alphabets are held until a person at XVOIS allows them. Anybody can report an agent, and XVOIS can stop one.
- `/api/internal/*` needs a secret of 32 characters or more. Without it the routes look like they do not exist.
- The server refuses to start when an aid for tests is set on Cloud Run or on a public address.
- The log never gets codes, tokens or addresses. `apps/web/e2e/owner-journey.test.ts` checks this against the real log.

## Residual risks

- Somebody who asks for 15 codes for the address of another person blocks new codes for that address for a day. Google, passkeys and open sessions keep working.
- There is no limit on emails for all people together. The mail provider's own limit is the last stop. Watch `signin.failed` with `CODE_LIMIT`.
- Limits per minute are counted per server. With 2 servers the real limit is up to twice as high. Money, codes and tokens are counted in the shared store.
- Whoever controls the DNS or the web server of a domain is its owner for XVOIS. This proves control, not that the business is honest.

- Formal external penetration testing has not been performed; a seeded fuzz/adversarial suite now runs in CI. See `docs/security/security-testing.md`.
- `npm audit` reports 1 moderate and 8 high advisories (24 December 2026), all under `cheerio`: slow parsing of hostile pages in `domutils` and `parse5`, and the `css-what` → `css-select` → `cheerio` chain (chained via `cheerio` → `cheerio-select`). The thread above limits the first kind on the server, and the command line tools read only pages that their user names. XVOIS only passes static selectors to cheerio, not user-controlled selector input; the upstream fix requires a breaking downgrade, and forcing `css-what@8.1.0` via npm overrides did not resolve cleanly. Tracked rather than forced.
- Teams, SSO and billing do not exist.
- A2A tasks are in-memory and streaming/push notifications are not implemented; cancellation of in-flight A2A server tasks is limited to task state rules.

## Generated artifacts

- Public files contain no credentials.
- `validateOawArtifacts` checks manifest, manifest `xvois` metadata, network, `links.json`, and `capabilities.json` structure and scans all generated artifacts (including `webmcp.js`) for secret-like values before exit code 0.
- `xvois check` also requires `discovery.json` to exist and be valid JSON.
