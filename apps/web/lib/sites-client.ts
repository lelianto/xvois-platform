import type {
  Answer,
  ApprovalInput,
  Preview,
  ProofLook,
  SiteDetails,
  SiteResults,
  SiteState,
  SiteSummary,
} from "@xvois/onboarding/contract";
import type { DomainVerificationMethod } from "@xvois/trust";

/** Every failed call gives this error. The message is for people. */
export class SitesError extends Error {
  constructor(
    /** A code of the API, or `UNREACHABLE` when no usable answer came back. */
    readonly code: string,
    message: string,
    readonly problem?: string,
  ) {
    super(message);
    this.name = "SitesError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

async function read(path: string, init: RequestInit): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new SitesError("UNREACHABLE", "XVOIS could not be reached. Check your connection and try again.");
  }
  const body: unknown = await response.json().catch(() => undefined);
  if (init.signal?.aborted) throw new DOMException("Stopped", "AbortError");
  if (!isRecord(body)) throw new SitesError("UNREACHABLE", "XVOIS could not answer. Try again in a moment.");
  return { ok: response.ok, body };
}

function errorOf(body: Record<string, unknown>): SitesError {
  const error = isRecord(body.error) ? body.error : {};
  return new SitesError(
    typeof error.code === "string" ? error.code : "UNREACHABLE",
    typeof error.message === "string" ? error.message : "XVOIS could not answer. Try again in a moment.",
    typeof error.problem === "string" ? error.problem : undefined,
  );
}

export async function call<T>(method: string, path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const { ok, body: answer } = await read(path, {
    method,
    cache: "no-store",
    ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
  if (!ok) throw errorOf(answer);
  return answer as T;
}

export const siteApi = (domain: string, action = "") => `/api/sites/${encodeURIComponent(domain)}${action}`;
const preview = (id: string, action = "") => `/api/sites/previews/${encodeURIComponent(id)}${action}`;

/** Reads a public website. This can take a minute. */
export const createPreview = (url: string, signal?: AbortSignal, manual?: true) =>
  call<Preview>("POST", "/api/sites/previews", { url, ...(manual ? { manual } : {}) }, signal);
export const getPreview = (id: string, signal?: AbortSignal) => call<Preview>("GET", preview(id), undefined, signal);
export const askPreview = (id: string, question: string) => call<Answer>("POST", preview(id, "/questions"), { question });

const states = new Map<string, SiteState>();
/** What this tab last heard about a website, so its page can open in the right frame before it is loaded. */
export const lastState = (domain: string): SiteState | undefined => states.get(domain);
function heard<T extends { domain: string; state: SiteState }>(site: T): T {
  states.set(site.domain, site.state);
  return site;
}

export const listSites = (signal?: AbortSignal) =>
  call<{ sites: SiteSummary[] }>("GET", "/api/sites", undefined, signal).then(({ sites }) => sites.map(heard));
export const createSite = (previewId: string) => call<SiteDetails>("POST", "/api/sites", { previewId }).then(heard);
export const getSite = (domain: string, signal?: AbortSignal) => call<SiteDetails>("GET", siteApi(domain), undefined, signal).then(heard);
export const removeSite = (domain: string) => call<{ removed: true }>("DELETE", siteApi(domain));
export const verifySite = (domain: string, method: DomainVerificationMethod) =>
  call<SiteDetails>("POST", siteApi(domain, "/verify"), { method });
/** Asks whether the proof is in place now, without a message when it is not. */
export const lookForProof = (domain: string, method: DomainVerificationMethod) =>
  call<ProofLook>("POST", siteApi(domain, "/look"), { method });
export const checkAgentCard = (domain: string) => call<{ ready: boolean }>("POST", siteApi(domain, "/agent-card"), {});
export const approveContent = (domain: string, input: ApprovalInput) => call<SiteDetails>("PUT", siteApi(domain, "/content"), input);
export const askSite = (domain: string, question: string) => call<Answer>("POST", siteApi(domain, "/questions"), { question });
export const publishSite = (domain: string) => call<SiteDetails>("POST", siteApi(domain, "/publish"), {});
export const pauseSite = (domain: string) => call<SiteDetails>("POST", siteApi(domain, "/pause"), {});
export const refreshSite = (domain: string) => call<SiteDetails>("POST", siteApi(domain, "/refresh"), {});
export const setAutomaticUpdates = (domain: string, automatic: boolean) =>
  call<SiteDetails>("PUT", siteApi(domain, "/updates"), { automatic });

export const getResults = (domain: string, signal?: AbortSignal) =>
  call<SiteResults>("GET", siteApi(domain, "/results"), undefined, signal);

/** Tells the owner's numbers that somebody went on to the seller. The buyer never waits for it or hears that it failed. */
export function countClick(domain: string): void {
  const body = JSON.stringify({ domain });
  void fetch("/api/clicks", { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(
    () => undefined,
  );
}

export const reportAgent = (domain: string, reason: string) => call<{ received: true }>("POST", "/api/reports", { domain, reason });

/** Asks a live agent at its public A2A address, the same one that other agents use. */
export async function askAgent(domain: string, question: string, offerId?: string): Promise<Answer> {
  const { ok, body } = await read(`/agents/${encodeURIComponent(domain)}/a2a`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "SendMessage",
      params: {
        message: {
          messageId: crypto.randomUUID(),
          role: "ROLE_USER",
          parts: offerId ? [{ data: { action: "ask", question, offerId } }] : [{ text: question, mediaType: "text/plain" }],
        },
      },
    }),
  });
  // A JSON-RPC error has a number as its code. Its text is for programs, so people get another one.
  if (!ok || body.error) {
    if (isRecord(body.error) && typeof body.error.code === "string") throw errorOf(body);
    throw new SitesError("A2A_ERROR", "The agent could not answer this. Ask it in another way.");
  }
  const message = isRecord(body.result) && isRecord(body.result.message) ? body.result.message : {};
  const parts = (Array.isArray(message.parts) ? message.parts : []).filter(isRecord);
  const text = parts.find((part) => typeof part.text === "string")?.text;
  const data = parts.map((part) => part.data).find(isRecord);
  if (typeof text !== "string") throw new SitesError("A2A_ERROR", "The agent sent an answer that cannot be shown. Try again.");
  return {
    text,
    answered: data?.answered === true,
    ...(typeof data?.buyUrl === "string" ? { buyUrl: data.buyUrl } : {}),
    ...(Array.isArray(data?.offerIds) ? { offerIds: data.offerIds.filter((id): id is string => typeof id === "string") } : {}),
    sources: (Array.isArray(data?.sources) ? data.sources : []).filter((source): source is string => typeof source === "string"),
  };
}

export const signInPath = (next: string) => `/signin?next=${encodeURIComponent(next)}`;
export const sitePath = (domain: string) => `/sites/${encodeURIComponent(domain)}`;

/** Accepts `shop.example` as well as a full address. */
export function readAddress(text: string): { url: string } | { error: string } {
  const value = text.trim();
  if (!value) return { error: "Enter the address of your website." };
  const hint = "Enter a website address, for example yourshop.com.";
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  if (/\s/.test(value) || !URL.canParse(full)) return { error: hint };
  const url = new URL(full);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !/[^.]\.[^.]/.test(url.hostname)) return { error: hint };
  return { url: url.href };
}

/** Only a web address becomes a link. The host is written in plain letters, so a look-alike shows as `xn--`. */
export function webAddress(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
}

/** Text from a website without the invisible characters that can turn the reading direction or hide something. */
export function plainText(text: string): string {
  return text.replace(/[\p{Cc}\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/gu, (character) =>
    character === "\n" || character === "\t" ? character : "",
  );
}
