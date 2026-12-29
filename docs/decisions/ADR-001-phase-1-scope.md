# ADR-001: Phase 0/1 stack and scope

Date: 2026-12-20
Status: Accepted

## Context

The repository was empty. The blueprint asks for protocol reconnaissance first, then the smallest
vertical slice: URL -> discovered capabilities -> validated agent bundle.

## Findings

- Official protocol repo: `https://github.com/cognizant-ai-labs/agentic-web` (Apache-2.0).
- MVP spec: Profile 0.3 (2026-11-18). Public files: `agent-manifest.json`, `<network>.network.json`,
  `links.json`, optional `.well-known/nsdeploy/`. Runtime reference: `cognizant-ai-lab/nsdeploy`.
- The README notes a validation script "will be in this repo before the challenge deadline". It was not
  present in the public tree when checked, so no official conformance command exists yet.
- `agentify-website` skill scripts need Node.js 22+ (`build_network.mjs --check`, `serve_site.mjs`,
  `check_partner.mjs`).

## Decisions

1. Use npm workspaces (npm 11 is installed, pnpm is not). Revisit when pnpm is available or a monorepo task cache is needed.
2. Use Node.js built-in `fetch` + Cheerio for Phase 1. Defer Playwright, Crawlee, and Stagehand until JS-rendered pages need them.
3. All discovery is deterministic and read-only. The Gemini adapter is available in `@xvois/ai` but is not wired into discovery yet.
4. Use our own structural artifact validator until the official validator is published.
5. Form capabilities are represented in the IR as `site_action` candidates, held back by the publish gate.

## Open questions for the founder

- Which hosted runtime path should Phase 2 integrate: reuse `nsdeploy` browser runtime assets or implement a minimal runtime from the spec?
- Should the official validator (when published) be vendored or called via its script?
- Which package manager will CI use?
