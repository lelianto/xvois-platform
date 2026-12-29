# ADR-002: Phase 2 discovery adapters, Capability IR 0.2.0, and minimal runtime

Date: 2026-12-20
Status: Accepted

## Context

Phase 1 proved URL -> validated Open Agentic Web bundle. Public URL tests showed the bundle was valid
but could not run. The roadmap was adjusted:

- P0 must prove XVOIS can recognise, understand, and use websites that do not implement XVOIS.
- XVOIS should first be an interoperability layer: consume existing declarations (A2A Agent Card,
  RFC 9727 API Catalog, OpenAPI, Schema.org, HTML) before pushing its own manifest.
- P0 priority 1–3 (discovery, Capability IR, compiler/manifest) must connect directly to a runtime.

## Decisions

1. Discovery runs as optional adapters in roadmap order: robots.txt, XVOIS manifest, `.well-known`
   (A2A Agent Card, RFC 9727 API Catalog, experimental `/.well-known/ai`), sitemap, Schema.org,
   HTML analyzer, OpenAPI. Every probe is recorded in `discovery.json`. Failures never stop other adapters.
2. `/.well-known/ai` is an Internet-Draft. The adapter only records presence and top-level keys and
   never creates executable capabilities from it.
3. Capability IR moves to `0.2.0` with required provenance (`source`), `confidence`, `execution`
   reference, `verification` strategy, and new invocation kinds `api_read` and `a2a_skill`.
   The publish gate is unchanged. `a2a_skill`, `navigate`, and form actions stay held back until an
   execution adapter is wired and tested.
   Narrow `api_read` slice: an OpenAPI GET operation is verified only when the document declares it
   public (empty `security`, or no `security` with `x-access: Public`) and a live GET probe returns a
   2xx JSON or text body. At most one such operation is published per site. The runtime runs the checked
   GET and returns the response without a model call. All other OpenAPI operations stay held back.
4. `verified` keeps its meaning: schema and definition-level test passed. It is not proof of a live
   write action.
5. Builds are deterministic: capability lists are sorted by id and `generatedAt` comes from the compile
   clock (`now` option, default current time).
6. Minimal runtime has two paths:
   - Browser: static vanilla JS served by `xvois serve`, loads the bundle, runs `read_page` capabilities
     only, uses visitor-supplied Gemini key (BYOK) against the public REST API. The key never goes to
     the XVOIS server. Page text comes from `/api/page` limited to URLs in published capabilities.
   - Terminal: `xvois invoke` uses `@xvois/runtime` with the server-side Gemini adapter and budget ledger.
7. Runtime checks are deterministic and ordered: published capability -> supported kind -> argument
   schema -> permission scopes/approval -> page load -> model call -> outcome verification.
   Outcome verification requires a non-empty answer and a `sourceUrl` equal to the loaded page URL.
8. No framework or build step for the browser runtime. It is a minimal reference, not a full
   Open Agentic Web runtime.

## Consequences

- Real public websites yield read capabilities from HTML without any XVOIS support.
- Sites that publish A2A cards, API catalogs, or OpenAPI descriptions produce held-back candidates
  with visible provenance instead of executable actions.
- Voice, cross-domain workflow, Studio, write automation, change detection, and self-healing remain
  future work.
- The browser runtime uses the public Gemini REST schema format, which is separate from the Zod
  schemas in `@xvois/runtime`. Keep both in sync when the answer shape changes.
