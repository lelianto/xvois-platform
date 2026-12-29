import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAgentBundle, discoverCapabilities, extractPage, type CapabilityDefinition } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { ControlPlane, type AuthContext, type ControlPlaneOptions, type HandlerHttpRequest, type HandlerTransport } from "../src/index.js";

export const SITE_URL = "https://hotel.example/";
export const TOKEN = "xvois-token-0123456789abcdef";
export const NOW = "2026-01-01T00:00:00.000Z";
const HTML = `<html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD.</p>
<form action="/book" method="post"><input name="name"><input name="nights"></form></body></html>`;

const dirs: string[] = [];

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "xvois-control-"));
  dirs.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

export function formCapability(overrides: Partial<CapabilityDefinition> = {}, siteUrl = SITE_URL): CapabilityDefinition {
  const form = discoverCapabilities([extractPage(HTML, siteUrl)], NOW).capabilities.find((item) => item.invocation.kind === "site_action");
  if (!form) throw new Error("fixture form missing");
  return {
    ...form,
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, nights: { type: "integer" } },
      required: ["name"],
      additionalProperties: false,
    },
    ...overrides,
  };
}

export function lowRiskCapability(): CapabilityDefinition {
  const form = formCapability();
  return { ...form, riskLevel: "low", permissions: form.permissions.map((item) => ({ ...item, requiresApproval: false })) };
}

export function bundleFiles(capabilities: CapabilityDefinition[] = [formCapability()], siteUrl = SITE_URL): Record<string, string> {
  const bundle = buildAgentBundle({
    site: { url: siteUrl, title: "Harbor Hotel" },
    capabilities,
    publishable: () => false,
    generatedAt: NOW,
  });
  return buildOawArtifacts(bundle).files;
}

export interface Harness {
  cp: ControlPlane;
  owner: AuthContext;
  agent: AuthContext;
  ownerToken: string;
  agentToken: string;
  dataDir: string;
  clock: { now: string };
  calls: HandlerHttpRequest[];
  formId: string;
  reopen(overrides?: Partial<ControlPlaneOptions>): ControlPlane;
}

export async function setup(overrides: Partial<ControlPlaneOptions> = {}, capability = formCapability()): Promise<Harness> {
  const dataDir = overrides.dataDir ?? tempDir();
  const clock = { now: NOW };
  const calls: HandlerHttpRequest[] = [];
  const handlerTransport: HandlerTransport = async (request) => {
    calls.push(request);
    return { status: 200, contentType: "application/json", headers: {}, body: JSON.stringify({ ok: true, n: calls.length }) };
  };
  const options: ControlPlaneOptions = {
    dataDir,
    now: () => clock.now,
    domainToken: () => TOKEN,
    fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${TOKEN}` }),
    handlerTransport,
    ...overrides,
  };
  const cp = new ControlPlane(options);
  const boot = cp.bootstrapWorkspace("Test Workspace");
  const owner = cp.authenticate(boot.ownerToken);
  const agent = cp.authenticate(boot.agentToken);
  if (!owner || !agent) throw new Error("auth failed");
  cp.installBundle(owner, bundleFiles([capability]));
  await cp.verifyDomain(owner, { siteUrl: SITE_URL, token: TOKEN });
  cp.registerHandler(owner, { capabilityId: capability.id, url: "https://hotel.example/book", owner: "Ada" });
  return {
    cp,
    owner,
    agent,
    ownerToken: boot.ownerToken,
    agentToken: boot.agentToken,
    dataDir,
    clock,
    calls,
    formId: capability.id,
    reopen: (extra = {}) => new ControlPlane({ ...options, ...extra }),
  };
}
