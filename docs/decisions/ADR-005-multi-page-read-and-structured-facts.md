# ADR-005: Multi-page read capabilities and structured pricing facts

Date: 2026-12-20
Status: Accepted

## Context

Compiling a homepage only produced a `read_page` capability for the start page plus a `navigate` capability
for linked paths. The runtime does not execute `navigate`, so pages such as `/pricing` or product pages
were crawled (for forms/sitemap) but never readable by the model. seller-c.example's `/pricing` page is
server-rendered HTML containing full plan prices ($0, $19, $69, Pay As You Go), confirming the gap was on
the XVOIS side rather than the site.

## Decisions

1. `discoverCapabilities` emits a low-risk `read_<slug>` `read_page` capability for every crawled page
   except the start page, using the page pathname slug (e.g. `/plans/pro` → `read_plans_pro`). Each
   carries a required `topic` input, `site:read` permission, page evidence, html-read execution and
   read_text verification, so the existing publish gate, browser runtime, MCP, WebMCP, A2A and `/api/page`
   allowlist work unchanged.
2. Pages containing a password/login form are skipped with a recorded reason; pages with fewer than 20
   characters of readable text are skipped as too thin to be useful.
3. `extractPage` collects JSON-LD `Product`, `Service`, `Offer`, and `AggregateOffer` facts (name,
   description, price/low-high range, currency) and prepends a compact `Structured facts:` line to page
   text, keeping the body text cap at 8000 characters so pricing/product facts survive truncation.
4. Schema.org type collection now walks nested JSON-LD nodes (including `offers`), and all structured
   facts remain untrusted data subject to quote/source grounding.

## Consequences

- One homepage compile now exposes multiple page-reading capabilities (tested on seller-c.example:
  `read_pricing`, `read_about`, `read_docs_cli`, `read_docs_mcp`, etc. published alongside the public
  OpenAPI operation).
- `navigate` is still not executable; links beyond crawl limits (`--max-pages` / `--max-depth`) or in
  JS-rendered SPAs still need a future headless-browser adapter or direct compilation of that URL.
- Tests: `packages/compiler/test/pages.test.ts`, structured JSON-LD extraction in
  `packages/compiler/test/compiler.test.ts`, and updated pipeline published-id expectations.
