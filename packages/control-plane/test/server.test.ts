import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage, type CapabilityDefinition } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { startControlServer, type ControlServer, type HandlerHttpRequest } from "../src/index.js";

const SITE_URL = "https://hotel.example/";
const TOKEN = "xvois-token-0123456789abcdef";
const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD.</p>
<form action="/book" method="post"><input name="name"></form></body></html>`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
});

function bundleFiles(): { files: Record<string, string>; capabilityId: string } {
  const form = discoverCapabilities([extractPage(HTML, SITE_URL)], NOW).capabilities.find(
    (item) => item.invocation.kind === "site_action",
  ) as CapabilityDefinition | undefined;
  if (!form) throw new Error("fixture form missing");
  const bundle = buildAgentBundle({
    site: { url: SITE_URL, title: "Harbor Hotel" },
    capabilities: [form],
    publishable: () => false,
    generatedAt: NOW,
  });
  return { files: buildOawArtifacts(bundle).files, capabilityId: form.id };
}

interface ServerHarness {
  server: ControlServer;
  base: string;
  ownerToken: string;
  agentToken: string;
  capabilityId: string;
  handlerCalls: HandlerHttpRequest[];
}

async function setup(): Promise<ServerHarness> {
  const dataDir = mkdtempSync(join(tmpdir(), "xvois-control-server-"));
  dirs.push(dataDir);
  const handlerCalls: HandlerHttpRequest[] = [];
  const server = await startControlServer({
    dataDir,
    port: 0,
    now: () => NOW,
    domainToken: () => TOKEN,
    fetchText: async (url) =>
      url.includes("hotel.example") ? { status: 200, text: `xvois-domain-verification=${TOKEN}` } : { status: 404, text: "" },
    handlerTransport: async (request) => {
      handlerCalls.push(request);
      return {
        status: 200,
        contentType: "application/json",
        headers: {},
        body: JSON.stringify({ ok: true, id: "booking_http_1" }),
      };
    },
  });
  const boot = server.controlPlane.bootstrapWorkspace("HTTP test");
  return {
    server,
    base: server.url.replace(/\/$/, ""),
    ownerToken: boot.ownerToken,
    agentToken: boot.agentToken,
    capabilityId: "submit_form_unknown",
    handlerCalls,
  };
}

async function jsonRequest(
  url: string,
  options: { method?: string; token?: string; body?: unknown } = {},
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const response = await fetch(url, {
    method: options.method ?? "GET",
    headers: {
      ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
      ...(options.body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

describe("control plane HTTP server", () => {
  it("requires bearer auth, enforces roles on handler registration and consent, and exposes the full task lifecycle", async () => {
    const harness = await setup();
    const { files, capabilityId } = bundleFiles();
    harness.capabilityId = capabilityId;
    try {
      expect((await jsonRequest(`${harness.base}/health`)).status).toBe(200);
      const noAuth = await jsonRequest(`${harness.base}/api/actions`);
      expect(noAuth.status).toBe(401);
      expect(noAuth.payload.error).toBe("UNAUTHORIZED");
      const badToken = await jsonRequest(`${harness.base}/api/actions`, { token: "bad" });
      expect(badToken.status).toBe(401);

      const installed = await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.ownerToken,
        body: { files },
      });
      expect(installed.status).toBe(200);
      expect(installed.payload.heldBack).toBe(1);

      const forbiddenInstall = await jsonRequest(`${harness.base}/api/bundles`, {
        method: "POST",
        token: harness.agentToken,
        body: { files },
      });
      expect(forbiddenInstall.status).toBe(403);
      expect(forbiddenInstall.payload.error).toBe("FORBIDDEN");

      const domain = await jsonRequest(`${harness.base}/api/domains/verify`, {
        method: "POST",
        token: harness.ownerToken,
        body: { siteUrl: SITE_URL, token: TOKEN, method: "well-known" },
      });
      expect(domain.status).toBe(200);
      expect((domain.payload as { domain?: string }).domain).toBe("hotel.example");

      const forbiddenHandler = await jsonRequest(`${harness.base}/api/handlers`, {
        method: "POST",
        token: harness.agentToken,
        body: { capabilityId, url: "https://hotel.example/book", owner: "Ada" },
      });
      expect(forbiddenHandler.status).toBe(403);

      const handler = await jsonRequest(`${harness.base}/api/handlers`, {
        method: "POST",
        token: harness.ownerToken,
        body: { capabilityId, url: "https://hotel.example/book", method: "POST", owner: "Ada" },
      });
      expect(handler.status).toBe(200);
      expect(handler.payload).toMatchObject({ capabilityId, active: true });

      const policy = await jsonRequest(`${harness.base}/api/policies/${capabilityId}`, {
        method: "PUT",
        token: harness.ownerToken,
        body: { requiresApproval: true, consentTtlSeconds: 60 },
      });
      expect(policy.status).toBe(200);

      const actions = await jsonRequest(`${harness.base}/api/actions`, { token: harness.agentToken });
      expect(actions.status).toBe(200);
      const actionItems = actions.payload.actions as Array<{ capabilityId: string; ownerApproved: boolean; handler?: unknown }>;
      expect(actionItems).toHaveLength(1);
      expect(actionItems[0]).toMatchObject({ capabilityId, ownerApproved: true });

      const invalidBody = await fetch(`${harness.base}/api/tasks`, {
        method: "POST",
        headers: { authorization: `Bearer ${harness.agentToken}`, "content-type": "application/json" },
        body: "{not json",
      });
      expect(invalidBody.status).toBe(400);

      const started = await jsonRequest(`${harness.base}/api/tasks`, {
        method: "POST",
        token: harness.agentToken,
        body: { steps: [{ capabilityId, args: { name: "Ada" } }], requestedBy: "agent-1" },
      });
      expect(started.status).toBe(200);
      const task = started.payload as unknown as {
        id: string;
        status: string;
        pendingConsent?: { id: string };
      };
      expect(task.status).toBe("awaiting_consent");
      expect(task.pendingConsent?.id).toBeTruthy();
      expect(harness.handlerCalls).toHaveLength(0);

      const consentId = task.pendingConsent?.id ?? "";
      const consent = await jsonRequest(`${harness.base}/api/consents/${consentId}`, { token: harness.agentToken });
      expect(consent.status).toBe(200);
      expect(consent.payload).toMatchObject({ id: consentId, status: "pending" });

      const forbiddenApprove = await jsonRequest(`${harness.base}/api/consents/${consentId}/approve`, {
        method: "POST",
        token: harness.agentToken,
        body: { actor: "Agent" },
      });
      expect(forbiddenApprove.status).toBe(403);

      const approved = await jsonRequest(`${harness.base}/api/consents/${consentId}/approve`, {
        method: "POST",
        token: harness.ownerToken,
        body: { actor: "Ada" },
      });
      expect(approved.status).toBe(200);
      const completed = approved.payload as unknown as {
        status: string;
        receipts: Array<{ bodyPreview: string }>;
      };
      expect(completed.status).toBe("completed");
      expect(completed.receipts[0]?.bodyPreview).toContain("booking_http_1");
      expect(harness.handlerCalls).toHaveLength(1);

      const fetched = await jsonRequest(`${harness.base}/api/tasks/${task.id}`, { token: harness.agentToken });
      expect(fetched.status).toBe(200);
      expect(fetched.payload.status).toBe("completed");

      const replay = await jsonRequest(`${harness.base}/api/consents/${consentId}/approve`, {
        method: "POST",
        token: harness.ownerToken,
        body: { actor: "Ada" },
      });
      expect(replay.status).toBe(409);

      const audit = await jsonRequest(`${harness.base}/api/audit?limit=20`, { token: harness.ownerToken });
      expect(audit.status).toBe(200);
      expect((audit.payload.audit as Array<{ action: string }>).some((entry) => entry.action === "task.completed")).toBe(true);

      const missing = await jsonRequest(`${harness.base}/api/tasks/does-not-exist`, { token: harness.agentToken });
      expect(missing.status).toBe(404);
    } finally {
      await harness.server.close();
    }
  });
});
