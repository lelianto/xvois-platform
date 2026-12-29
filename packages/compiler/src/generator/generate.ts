import type { CapabilityDefinition } from "../capability-ir/schema.js";
import type { Offer } from "../offers/schema.js";

export interface AgentBundle {
  bundleVersion: string;
  generatedAt: string;
  site: { url: string; title: string };
  networkName: string;
  frontAgent: string;
  /** Capabilities that passed the publish gate. Sorted by id for deterministic builds. */
  capabilities: CapabilityDefinition[];
  /** Capabilities kept for owner review. They are not published as callable tools. */
  heldBack: CapabilityDefinition[];
  /** Priced offers extracted from the site. Sorted by id for deterministic builds. */
  offers: Offer[];
}

export function toNetworkName(url: string, fallback = "xvois_site"): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const slug = host
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    return /^[a-z]/.test(slug) ? slug.slice(0, 48) : fallback;
  } catch {
    return fallback;
  }
}

const byId = (a: CapabilityDefinition, b: CapabilityDefinition): number => a.id.localeCompare(b.id);

/** Builds the portable bundle in the Neuro SAN data model used by the Open Agentic Web MVP profile. */
export function buildAgentBundle(input: {
  site: { url: string; title: string };
  capabilities: CapabilityDefinition[];
  publishable: (capability: CapabilityDefinition) => boolean;
  offers?: Offer[];
  generatedAt?: string;
  bundleVersion?: string;
}): AgentBundle {
  const networkName = toNetworkName(input.site.url);
  const published: CapabilityDefinition[] = [];
  const heldBack: CapabilityDefinition[] = [];
  for (const capability of input.capabilities) {
    if (input.publishable(capability)) published.push(capability);
    else heldBack.push(capability);
  }
  published.sort(byId);
  heldBack.sort(byId);
  const offers = [...(input.offers ?? [])].sort((a, b) => a.id.localeCompare(b.id));
  return {
    bundleVersion: input.bundleVersion ?? "0.2.0",
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    site: input.site,
    networkName,
    frontAgent: `${networkName}_assistant`,
    capabilities: published,
    heldBack,
    offers,
  };
}
