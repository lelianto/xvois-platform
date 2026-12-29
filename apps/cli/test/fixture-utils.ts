import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { makeCapability } from "@xvois/compiler";

/** Writes generated artifact files below a directory, creating parent folders. */
export async function writeArtifactFiles(directory: string, files: Record<string, string>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const target = join(directory, relative);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
}

/** A public `api_read` capability. It needs no model, so tests can really run it. */
export function publicApiCapability(url: string) {
  return makeCapability(
    {
      id: "api_list_public",
      name: "List public items",
      description: "GET /public from the site OpenAPI description.",
      inputSchema: { type: "object", properties: { limit: { type: "integer" } }, required: [], additionalProperties: false },
      outputSchema: { type: "object" },
      invocation: { kind: "api_read", url, method: "GET" },
      preconditions: [],
      permissions: [{ scope: "site:read", reason: "Reads public data.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [{ type: "source", url: `${url}/openapi.json`, note: "Observed.", observedAt: "2026-01-01T00:00:00.000Z" }],
      source: { adapter: "openapi", url: `${url}/openapi.json` },
      confidence: 0.8,
      execution: { adapter: "http-get", params: { url, method: "GET", access: "public" } },
      verification: { strategy: "api_probe", description: "Probe GET." },
    },
    "2026-01-01T00:00:00.000Z",
  );
}
