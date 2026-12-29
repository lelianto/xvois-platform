# Capability IR

Defined in `packages/compiler/src/capability-ir/schema.ts`.

Fields: `id`, `name`, `description`, `version`, `inputSchema`, `outputSchema`, `invocation`,
`preconditions`, `permissions` (`scope`, `reason`, `requiresApproval`), `riskLevel`, `evidence`,
`status`.

Invocation kinds: `read_page`, `navigate`, `site_action`.

Statuses: `discovered`, `draft`, `owner_confirmed`, `testing`, `verified`, `disabled`, `needs_review`.

Allowed transitions:

```text
discovered     -> draft | disabled | needs_review
draft          -> owner_confirmed | testing | needs_review | disabled
owner_confirmed-> testing | needs_review | disabled
testing        -> verified | needs_review | disabled
verified       -> needs_review | disabled
disabled       -> draft
needs_review   -> draft | disabled
```

Rules:

- Discovery always emits `discovered`.
- Only `verifyCapability` can move a capability to `verified`, and it always adds `test` evidence.
- `verifyCapability` runs only on `discovered`, `draft`, `owner_confirmed`, or `testing`. Other statuses stay unchanged.
- The publish gate requires: valid schema, status `verified`, at least one `test` evidence item,
  not `high` risk, and approval required for any non-low-risk capability.
- Protocol serialization lives in `packages/protocol-adapters`, not in the IR.
