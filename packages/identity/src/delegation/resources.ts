import { isLoopbackHostname, XvoisError } from "@xvois/shared";
import { ClientDocuments } from "./clients.js";

/** What access tokens can be made for: the MCP server and the REST API. A token for one does not work at the other. */
export function agentResources(publicUrl: string): [mcp: string, api: string] {
  const { origin } = new URL(publicUrl);
  return [`${origin}/mcp`, `${origin}/api/v1`];
}

/**
 * `XVOIS_OAUTH_LOCAL_CLIENTS=1` accepts assistants that run on this computer, for tests of the whole flow. It opens the
 * loopback network to addresses that a stranger chooses, so it does not start on a public server.
 */
export function clientDocumentsFromEnv(publicUrl: string, env: Record<string, string | undefined> = process.env): ClientDocuments {
  const allowLocal = env.XVOIS_OAUTH_LOCAL_CLIENTS === "1";
  if (allowLocal && (env.K_SERVICE || !isLoopbackHostname(new URL(publicUrl).hostname))) {
    throw new XvoisError("CONFIG_ERROR", "XVOIS_OAUTH_LOCAL_CLIENTS is for tests on this computer only. Remove it from this server.");
  }
  return new ClientDocuments({ publicUrl, allowLocal });
}
