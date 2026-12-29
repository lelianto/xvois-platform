# ADR-004: LLM-agnostic model layer (DeepSeek, OpenAI-compatible, Gemini)

Date: 2026-12-20
Status: Accepted

## Context

The provider contract in `@xvois/ai` was already an interface (`AiProvider`), but the implementation, env
wiring, and browser runtime were Gemini-specific. The operator only has a DeepSeek API key, and the product
should not depend on a single model vendor. We verified DeepSeek's Chat Completions API allows browser
CORS preflight from a localhost origin with `authorization,content-type` headers, so both server-side
and BYOK browser paths can support it directly.

## Decisions

1. **Generic OpenAI-compatible adapter.** `createOpenAiCompatibleProvider` posts to
   `<baseUrl>/chat/completions` with `Authorization: Bearer <key>`, `response_format: {type:"json_object"}`
   (configurable), `stream: false`, and appends a JSON Schema instruction generated from the caller's Zod
   schema via `z.toJSONSchema`. Output is parsed and always re-validated with the caller's Zod schema.
   Usage maps `prompt_tokens` / `completion_tokens` into `BudgetLedger.reserve` / `settleReservation` and
   releases on failure. HTTP errors are redacted; cancellation maps to `REQUEST_CANCELLED`.
2. **DeepSeek convenience provider.** `createDeepSeekProvider` defaults to
   `https://api.deepseek.com` and `deepseek-chat`; `deepseek-reasoner` is also supported. Model registry
   pricing entries are estimates only (verify provider pricing separately).
3. **Provider selection factory.** `createProviderFromEnv` resolves:
   - explicit `XVOIS_LLM_PROVIDER=deepseek|gemini|openai-compatible`;
   - otherwise auto-detect: `DEEPSEEK_API_KEY` → `GOOGLE_AI_STUDIO_API_KEY` → `XVOIS_LLM_BASE_URL` with
     `XVOIS_LLM_API_KEY`/`OPENAI_API_KEY`;
   - model precedence: explicit `model` option/CLI `--model` → `XVOIS_LLM_MODEL` → provider-specific model
     (`DEEPSEEK_MODEL`, `GEMINI_MODEL`) → provider default.
   CLI `xvois invoke`, `xvois mcp`, and `xvois serve` A2A use this factory instead of Gemini-only wiring.
4. **Browser BYOK remains local.** The runtime adds a custom Provider dropdown (DeepSeek default, Gemini
   option), updates the model list and key label/placeholder per provider, and sends the key directly to
   the chosen provider. DeepSeek uses the bearer header; Gemini keeps its existing query-parameter REST
   call. CSP `connect-src` is extended only with `https://api.deepseek.com`. Keys are still never sent to
   the XVOIS server and remain only in the tab.
5. **Design rules preserved.** Provider/model selects reuse the custom accessible combobox (no native
   `<select>`), chevron adjacent to the value, custom validation/toast, Poppins/Manrope semibold cap.

## Consequences

- Server-side calls work with DeepSeek, Gemini, or any OpenAI-compatible endpoint; browser BYOK supports
  DeepSeek and Gemini. A custom browser provider would require another CSP entry and UI provider config.
- Unknown custom model names estimate at $0 in the budget ledger unless added to `MODEL_REGISTRY`.
- Tests cover request shape/auth, schema guidance, budget settlement, error redaction, cancellation,
  env selection precedence, and both browser provider paths.

## Update 2026-12-23: current models

- DeepSeek announced that `deepseek-chat` and `deepseek-reasoner` would stop on 2026-07-24. The defaults are now
  `deepseek-flash` and `deepseek-v4-pro`. DeepSeek thinks by default, so requests send `thinking: {type:"disabled"}`.
- Google shut down `gemini-2.5-flash` on 2026-12-01. The runtime now offers `gemini-3.8-flash` and
  `gemini-3.5-flash-lite`. Gemini 3 always thinks and counts it as output, so requests allow 2000 output tokens
  instead of 800, `gemini-3.8-flash` uses the `LOW` level, and the budget ledger counts thinking tokens.
  `temperature` is no longer sent, because these models ignore it.
- `MODEL_REGISTRY` holds the highest published price: DeepSeek peak hours, and the `gemini-3.8-flash` price that
  starts on 2027-01-01.
- This replaces the query-parameter call in decision 4: the Gemini key now goes in the `x-goog-api-key` header.
- Sources: [DeepSeek pricing](https://api-docs.deepseek.com/quick_start/pricing),
  [DeepSeek updates](https://api-docs.deepseek.com/updates),
  [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing),
  [Gemini deprecations](https://ai.google.dev/gemini-api/docs/deprecations).
