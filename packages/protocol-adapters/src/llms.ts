import type { AgentBundle } from "@xvois/compiler";

/** Builds a deterministic llms.txt map from the published bundle. */
export function buildLlmsTxt(bundle: AgentBundle): string {
  const title = bundle.site.title || bundle.site.url;
  const lines = [`# ${title}`, "", `> Agent capabilities for ${title} (${bundle.site.url}).`, "", "## Capabilities", ""];
  if (bundle.capabilities.length === 0) {
    lines.push("- No verified capabilities yet.");
  } else {
    for (const capability of bundle.capabilities) {
      lines.push(`- [${capability.id}](${bundle.site.url}): ${capability.description}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
