import { AgentError, type AgentNetwork, isRecord, type PartnerRef, parseNetwork, selectNetwork } from "./network";
import { type PublishedOffers, parsePublishedOffers } from "./offers";

/** A partner's public files, read in the visitor's browser. All of it is untrusted. */
export interface PartnerSite extends PublishedOffers {
  ref: PartnerRef;
  network: AgentNetwork;
}

export interface ContactPartnerOptions {
  ref: PartnerRef;
  allowedPeers: readonly string[];
  /** Shows the destination and waits for a yes or no. Nothing is requested before it resolves to true. */
  askVisitor: (ref: PartnerRef) => Promise<boolean>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  signal?: AbortSignal;
}

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 15_000;

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new AgentError("PARTNER_UNAVAILABLE", "a file is too large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Reads one public file. It sends no cookies or referrer and follows no redirect, since that could be another site. */
async function readPublicJson(url: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<unknown> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const file = new URL(url).pathname;
  let response: Response;
  let text: string;
  try {
    response = await fetchImpl(url, {
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    text = response.ok ? await readLimited(response) : "";
  } catch (error) {
    if (signal?.aborted) throw new AgentError("STOPPED", "Stopped.");
    if (error instanceof AgentError) throw error;
    // The browser hides the reason: no file, no permission for other sites, or no connection.
    throw new AgentError(
      "PARTNER_UNAVAILABLE",
      `${file} could not be read. The site may not publish it, or may not let other sites read it`,
    );
  }
  if (response.status === 404) throw new AgentError("PARTNER_MISSING", `${file} was not found`);
  if (!response.ok) throw new AgentError("PARTNER_UNAVAILABLE", `${file} answered with error ${response.status}`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AgentError("PARTNER_UNAVAILABLE", `${file} is not valid JSON`);
  }
}

/**
 * Asks the visitor, then reads the partner's manifest, network and offers. Any missing or invalid file is an
 * error: there is no stored copy and no example price to fall back to.
 */
export async function contactPartner(options: ContactPartnerOptions): Promise<PartnerSite> {
  const { ref, signal } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  if (!options.allowedPeers.includes(ref.origin)) {
    throw new AgentError("NOT_ALLOWED", `This site does not list ${ref.host} as a partner, so it was not contacted.`);
  }
  if (!(await options.askVisitor(ref))) {
    throw new AgentError("DECLINED", `You said no. Nothing was sent to ${ref.host}.`);
  }
  try {
    const manifest = await readPublicJson(new URL("agent-manifest.json", ref.base).href, fetchImpl, signal);
    const entry = selectNetwork(manifest, ref.networkName);
    const networkUrl = new URL(entry.file, ref.base);
    if (networkUrl.origin !== ref.origin) throw new AgentError("PARTNER_UNAVAILABLE", "its agent file is at another address");
    const rawNetwork = await readPublicJson(networkUrl.href, fetchImpl, signal);
    const rawOffers = await readPublicJson(new URL(".well-known/xvois-offers.json", ref.base).href, fetchImpl, signal);
    return {
      ref,
      network: parseNetwork(rawNetwork, { name: entry.name, frontMan: entry.frontMan }),
      ...parsePublishedOffers(rawOffers, { host: ref.host, now: (options.now ?? Date.now)() }),
    };
  } catch (error) {
    if (!(error instanceof AgentError) || error.code === "STOPPED") throw error;
    const reason = error.message.replace(/\.$/, "");
    const lead =
      error.code === "PARTNER_MISSING"
        ? `${ref.label} does not publish its agent files yet`
        : `${ref.label}'s agent files could not be used`;
    throw new AgentError(error.code, `${lead}: ${reason}. No ${ref.label} prices are shown.`);
  }
}

/** The origins this site may contact, from its own manifest. */
export function allowedPeersOf(manifest: unknown): string[] {
  const peers = isRecord(manifest) && Array.isArray(manifest.allowed_peers) ? manifest.allowed_peers : [];
  return peers.filter((peer): peer is string => typeof peer === "string" && /^https:\/\/[^/*\s;,]+$/.test(peer));
}
