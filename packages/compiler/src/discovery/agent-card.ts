/** What discovery needs from an A2A Agent Card, whichever version of the format the site uses. */
export interface AgentCardSummary {
  name: string;
  /** As the card states it, for example "1.0" or "0.3.0". "unknown" when an old card leaves it out. */
  protocolVersion: string;
  /** JSON-RPC endpoint when the card has one, otherwise its first endpoint. */
  endpointUrl?: string;
  binding?: string;
  /** False when the endpoint is not on the card's own origin. The XVOIS client refuses those. */
  sameOrigin?: boolean;
  skills: unknown[];
}

interface CardEndpoint {
  url: string;
  binding: string;
  version: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toEndpoint(url: unknown, binding: unknown, version: string): CardEndpoint | undefined {
  if (typeof url !== "string" || !URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return undefined;
  return { url, binding: typeof binding === "string" && binding ? binding : "JSONRPC", version };
}

/** 1.0 cards list `supportedInterfaces`. */
function endpointsV1(interfaces: unknown[]): CardEndpoint[] {
  return interfaces.flatMap((item) => {
    if (!isRecord(item) || typeof item.protocolVersion !== "string") return [];
    return toEndpoint(item.url, item.protocolBinding, item.protocolVersion) ?? [];
  });
}

/** 0.3 cards have a main `url` and optional `additionalInterfaces`. */
function endpointsV03(card: Record<string, unknown>, version: string): CardEndpoint[] {
  const extra = Array.isArray(card.additionalInterfaces) ? card.additionalInterfaces : [];
  return [
    toEndpoint(card.url, card.preferredTransport, version),
    ...extra.map((item) => (isRecord(item) ? toEndpoint(item.url, item.transport, version) : undefined)),
  ].filter((item) => item !== undefined);
}

/** Reads an A2A 1.0 or 0.3 Agent Card. Returns undefined when the value is not a usable card. */
export function readAgentCard(value: unknown, cardUrl: string): AgentCardSummary | undefined {
  if (!isRecord(value) || typeof value.name !== "string" || !Array.isArray(value.skills)) return undefined;
  const { name, skills } = value;
  let endpoints: CardEndpoint[];
  let protocolVersion = "unknown";
  if (value.supportedInterfaces !== undefined) {
    endpoints = Array.isArray(value.supportedInterfaces) ? endpointsV1(value.supportedInterfaces) : [];
    if (endpoints.length === 0) return undefined;
  } else {
    if (typeof value.protocolVersion === "string" && value.protocolVersion) protocolVersion = value.protocolVersion;
    endpoints = endpointsV03(value, protocolVersion);
  }
  const jsonRpc = endpoints.filter((item) => item.binding.toUpperCase() === "JSONRPC");
  const best = jsonRpc.find((item) => /^1\.0(?:\.|$)/.test(item.version)) ?? jsonRpc[0] ?? endpoints[0];
  if (!best) return { name, protocolVersion, skills };
  return {
    name,
    protocolVersion: best.version,
    endpointUrl: best.url,
    binding: best.binding,
    sameOrigin: new URL(best.url).origin === new URL(cardUrl).origin,
    skills,
  };
}
