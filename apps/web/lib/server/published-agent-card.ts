import { safeFetchHtml, type SafeFetchOptions } from "@xvois/compiler";
import { z } from "zod";

const card = z.object({
  supportedInterfaces: z.array(z.object({ url: z.string(), protocolBinding: z.string(), protocolVersion: z.string() })),
  skills: z.array(z.object({ id: z.string() })),
});

export async function checkPublishedAgentCard(host: string, endpoint: string, network?: SafeFetchOptions) {
  try {
    const url = new URL("/.well-known/agent-card.json", "https://" + host);
    const page = await safeFetchHtml(url.href, {
      ...network,
      maxRedirects: 0,
      maxBytes: 65_536,
      timeoutMs: 3_000,
      allowedContentTypes: ["application/json"],
    });
    const parsed = card.safeParse(JSON.parse(page.body));
    const supportsA2a =
      parsed.success &&
      parsed.data.supportedInterfaces.some(
        (entry) => entry.url === endpoint && entry.protocolBinding === "JSONRPC" && entry.protocolVersion === "1.0",
      );
    const supportsSearch = parsed.success && parsed.data.skills.some(({ id }) => id === "search_offers");
    return { ready: supportsA2a && supportsSearch };
  } catch {
    return { ready: false };
  }
}
