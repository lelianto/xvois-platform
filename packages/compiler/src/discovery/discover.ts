import { IR_VERSION } from "../capability-ir/schema.js";
import type {
  CapabilityDefinition,
  EvidenceReference,
  ExecutionReference,
  InvocationDefinition,
  JsonSchema,
  PermissionRequirement,
  Provenance,
  RiskLevel,
  VerificationStrategy,
} from "../capability-ir/schema.js";
import type { ExtractedPage } from "../content/extract.js";

export interface DiscoveryResult {
  capabilities: CapabilityDefinition[];
  skipped: Array<{ reason: string; url: string }>;
}

export interface CandidateInput {
  id: string;
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  invocation: InvocationDefinition;
  preconditions: string[];
  permissions: PermissionRequirement[];
  riskLevel: RiskLevel;
  evidence: EvidenceReference[];
  source: Provenance;
  confidence: number;
  execution: ExecutionReference;
  verification: VerificationStrategy;
}

export const TEXT_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    answer: { type: "string", description: "Grounded answer built only from page content." },
    sourceUrl: { type: "string", description: "Page URL the answer comes from." },
  },
  required: ["answer", "sourceUrl"],
};

export function makeCapability(input: CandidateInput, _now: string): CapabilityDefinition {
  return {
    irVersion: IR_VERSION,
    id: input.id,
    name: input.name,
    description: input.description,
    version: "0.1.0",
    inputSchema: input.inputSchema,
    outputSchema: input.outputSchema,
    invocation: input.invocation,
    preconditions: input.preconditions,
    permissions: input.permissions,
    riskLevel: input.riskLevel,
    evidence: input.evidence,
    source: input.source,
    confidence: input.confidence,
    execution: input.execution,
    verification: input.verification,
    status: "discovered",
  };
}

export function toId(value: string): string {
  const cleaned = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return (/^[a-z]/.test(cleaned) ? cleaned : `cap_${cleaned}`).slice(0, 48).replace(/_+$/g, "");
}

/**
 * HTML analyzer: deterministic discovery from page content. No model output is trusted here:
 * each capability points to observed page evidence. Write-like candidates (forms)
 * are recorded as medium-risk and stay unverified until an owner and a test prove them.
 */
export function discoverCapabilities(pages: ExtractedPage[], now: string = new Date().toISOString()): DiscoveryResult {
  const capabilities: CapabilityDefinition[] = [];
  const skipped: Array<{ reason: string; url: string }> = [];
  const seenIds = new Set<string>();
  const add = (input: CandidateInput) => {
    let id = input.id;
    let counter = 2;
    while (seenIds.has(id)) {
      id = `${input.id}_${counter}`;
      counter += 1;
    }
    seenIds.add(id);
    capabilities.push(makeCapability({ ...input, id }, now));
  };

  const home = pages[0];
  if (!home) return { capabilities, skipped };

  add({
    id: "read_site_overview",
    name: "Read site overview",
    description: `Read the public content of ${home.title || new URL(home.url).hostname} and answer questions about it.`,
    inputSchema: {
      type: "object",
      properties: { topic: { type: "string", description: "What the visitor wants to know." } },
      required: ["topic"],
    },
    outputSchema: TEXT_OUTPUT,
    invocation: { kind: "read_page", pageUrl: home.url },
    preconditions: ["The start page is publicly reachable."],
    permissions: [{ scope: "site:read", reason: "Reads public page content.", requiresApproval: false }],
    riskLevel: "low",
    evidence: [
      { type: "page", url: home.url, note: `Observed page "${home.title}" with ${home.headings.length} headings.`, observedAt: now },
    ],
    source: { adapter: "html", url: home.url, note: "Metadata, headings, and visible text of the start page." },
    confidence: 0.9,
    execution: { adapter: "html-read", params: { pageUrl: home.url } },
    verification: {
      strategy: "read_text",
      description: "Fetch the page, extract readable text, and verify the model answer names the same source URL.",
    },
  });

  const linkTargets = home.links
    .map((link) => {
      try {
        return { url: new URL(link.href, home.url), text: link.text };
      } catch {
        return undefined;
      }
    })
    .filter((item): item is { url: URL; text: string } => item !== undefined && item.url.origin === new URL(home.url).origin)
    .filter((item, index, list) => list.findIndex((other) => other.url.pathname === item.url.pathname) === index)
    .slice(0, 8);

  if (linkTargets.length > 0) {
    add({
      id: "open_site_page",
      name: "Open a site page",
      description: "Navigate to a public page linked from the start page.",
      inputSchema: {
        type: "object",
        properties: { path: { type: "string", enum: linkTargets.map((target) => target.url.pathname) } },
        required: ["path"],
      },
      outputSchema: TEXT_OUTPUT,
      invocation: { kind: "navigate", pageUrl: home.url },
      preconditions: ["The requested path was linked from the start page."],
      permissions: [{ scope: "site:read", reason: "Navigates to public pages.", requiresApproval: false }],
      riskLevel: "low",
      evidence: linkTargets.map((target) => ({
        type: "dom" as const,
        url: home.url,
        locator: `a[href="${target.url.pathname}"]`,
        note: `Observed link "${target.text}" to ${target.url.pathname}.`,
        observedAt: now,
      })),
      source: { adapter: "html", url: home.url, note: "Links found in the start page HTML." },
      confidence: 0.8,
      execution: { adapter: "html-navigate", params: { pageUrl: home.url } },
      verification: { strategy: "navigation_list", description: "Check that every allowed path was observed as a link on the start page." },
    });
  }

  const MIN_READABLE_PAGE_TEXT = 20;

  const pageSlug = (pageUrl: string): string => {
    try {
      const pathname = new URL(pageUrl).pathname.replace(/^\/+|\/+$/g, "");
      const cleaned = pathname.replace(/[^A-Za-z0-9]+/g, "_") || "page";
      return toId(cleaned);
    } catch {
      return "page";
    }
  };

  pages.forEach((page) => {
    if (page.url === home.url || page.url === home.canonicalUrl) return;
    if (page.forms.some((form) => form.hasPasswordField)) {
      skipped.push({ reason: "Login or password page is not exposed as a read_page capability.", url: page.url });
      return;
    }
    if (page.text.trim().length < MIN_READABLE_PAGE_TEXT) {
      skipped.push({ reason: "Page has too little readable text to expose as a read_page capability.", url: page.url });
      return;
    }
    let pathLabel = page.url;
    try {
      pathLabel = new URL(page.url).pathname || page.url;
    } catch {
      // Keep the full URL as the fallback label.
    }
    const title = page.title || pathLabel;
    add({
      id: `read_${pageSlug(page.url)}`,
      name: `Read ${title}`.slice(0, 120),
      description: `Read the public content of ${title} (${page.url}) and answer questions about it.`,
      inputSchema: {
        type: "object",
        properties: { topic: { type: "string", description: "What the visitor wants to know." } },
        required: ["topic"],
      },
      outputSchema: TEXT_OUTPUT,
      invocation: { kind: "read_page", pageUrl: page.url },
      preconditions: ["The page is publicly reachable."],
      permissions: [{ scope: "site:read", reason: "Reads public page content.", requiresApproval: false }],
      riskLevel: "low",
      evidence: [
        {
          type: "page",
          url: page.url,
          note: `Observed page "${page.title}" with ${page.headings.length} headings and ${page.text.length} characters of text.`,
          observedAt: now,
        },
      ],
      source: { adapter: "html", url: page.url, note: "Crawled page linked from the start page or sitemap." },
      confidence: 0.85,
      execution: { adapter: "html-read", params: { pageUrl: page.url } },
      verification: {
        strategy: "read_text",
        description: "Fetch the page, extract readable text, and verify the model answer names the same source URL.",
      },
    });
  });

  pages.forEach((page) => {
    page.forms.forEach((form, formIndex) => {
      const label = page.forms.length > 1 ? `${formIndex + 1}` : "";
      const id = toId(`submit_form_${page.title || new URL(page.url).pathname}_${label}`);
      if (form.hasPasswordField || form.inputNames.length === 0) {
        skipped.push({ reason: "Login or empty form is never exposed by the compiler.", url: page.url });
        return;
      }
      let actionUrl = page.url;
      try {
        actionUrl = new URL(form.action || page.url, page.url).toString();
      } catch {
        actionUrl = page.url;
      }
      add({
        id,
        name: `Submit form on ${page.title || new URL(page.url).pathname}${label ? ` #${label}` : ""}`,
        description: `Submit the form on ${page.url}. Inputs: ${form.inputNames.join(", ")}.`,
        inputSchema: {
          type: "object",
          properties: Object.fromEntries(form.inputNames.map((name) => [name, { type: "string", description: `Form field ${name}.` }])),
          required: form.inputNames,
        },
        outputSchema: TEXT_OUTPUT,
        invocation: { kind: "site_action", actionName: toId(`${id}_handler`), method: form.method === "post" ? "POST" : "GET" },
        preconditions: ["The website owner confirms this form and registers a site action handler."],
        permissions: [{ scope: "site:write", reason: "Sends visitor data to the website.", requiresApproval: true }],
        riskLevel: "medium",
        evidence: [
          {
            type: "dom",
            url: page.url,
            locator: `form:nth-of-type(${formIndex + 1})`,
            note: `Observed ${form.method.toUpperCase()} form with fields: ${form.inputNames.join(", ")}.`,
            observedAt: now,
          },
        ],
        source: { adapter: "html", url: page.url, note: "HTML form element." },
        confidence: 0.6,
        execution: { adapter: "browser-form", params: { actionUrl, method: form.method.toUpperCase() } },
        verification: {
          strategy: "manual_review",
          description: "An owner must confirm the form and a test must prove the submission before publishing.",
        },
      });
    });
  });

  return { capabilities, skipped };
}
