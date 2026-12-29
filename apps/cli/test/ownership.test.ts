import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentBundle, discoverCapabilities, extractPage } from "@xvois/compiler";
import { buildOawArtifacts } from "@xvois/protocol-adapters";
import { createOwnerApproval, publishGate, verifyCapability, verifyWellKnownDomain } from "@xvois/trust";
import { approveBundleCapability, verifyDomain } from "../src/ownership.js";

const NOW = "2026-01-01T00:00:00.000Z";
const TOKEN = "xvois-token-0123456789abcdef";
const SITE_URL = "https://hotel.example/";
const HTML = `<html><head><title>Harbor Hotel</title></head><body><h1>Harbor Hotel</h1><p>Rooms from 80 USD.</p>
<form action="/book" method="post"><input name="name"></form></body></html>`;

async function writeFixtureBundle(): Promise<{ dir: string; readId: string; formId: string; discoveryContent: string }> {
  const candidates = discoverCapabilities([extractPage(HTML, SITE_URL)], NOW).capabilities;
  const form = candidates.find((item) => item.invocation.kind === "site_action");
  if (!form) throw new Error("fixture form missing");
  const bundle = buildAgentBundle({
    site: { url: SITE_URL, title: "Harbor Hotel" },
    capabilities: candidates,
    publishable: (capability) => capability.id === "read_site_overview",
    generatedAt: NOW,
  });
  const files = buildOawArtifacts(bundle).files;
  files["discovery.json"] = JSON.stringify({ marker: "preserve-me" }, null, 2);
  const dir = await mkdtemp(join(tmpdir(), "xvois-owner-flow-"));
  for (const [relative, content] of Object.entries(files)) {
    const target = join(dir, relative);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return { dir, readId: "read_site_overview", formId: form.id, discoveryContent: files["discovery.json"]! };
}

describe("domain verification command helpers", () => {
  it("verifies well-known and DNS TXT checks through injectable transports", async () => {
    const record = await verifyDomain({
      siteUrl: SITE_URL,
      token: TOKEN,
      method: "well-known",
      now: NOW,
      fetchText: async (url) => {
        expect(url).toBe("https://hotel.example/.well-known/xvois-domain-verification.txt");
        return { status: 200, text: `xvois-domain-verification=${TOKEN}` };
      },
    });
    expect(record.domain).toBe("hotel.example");
    expect(record.method).toBe("well-known");

    const dnsRecord = await verifyDomain({
      siteUrl: SITE_URL,
      token: TOKEN,
      method: "dns-txt",
      now: NOW,
      lookupTxt: async (name) => {
        expect(name).toBe("_xvois-challenge.hotel.example");
        const values = [`xvois-verification=${TOKEN}`];
        return { agreed: values, seen: values };
      },
    });
    expect(dnsRecord.method).toBe("dns-txt");

    await expect(
      verifyDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        method: "well-known",
        now: NOW,
        fetchText: async () => ({ status: 200, text: "wrong" }),
      }),
    ).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
  });
});

describe("owner approval over a bundle directory", () => {
  it("confirms a held-back capability, records evidence, and preserves discovery output", async () => {
    const fixture = await writeFixtureBundle();
    try {
      const domainVerification = await verifyWellKnownDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        now: NOW,
        fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${TOKEN}` }),
      });
      const result = await approveBundleCapability({
        bundleDir: fixture.dir,
        capabilityId: fixture.formId,
        owner: "Ada",
        domainVerification,
        now: NOW,
        requiresApproval: true,
      });
      expect(result.capability.status).toBe("owner_confirmed");
      expect(result.approval.owner).toBe("Ada");
      expect(result.approval.requiresApproval).toBe(true);
      expect(result.capability.evidence.some((item) => item.type === "owner")).toBe(true);

      const capabilities = JSON.parse(await readFile(join(fixture.dir, "capabilities.json"), "utf8")) as {
        published: Array<{ id: string; status: string }>;
        heldBack: Array<{ id: string; status: string }>;
      };
      expect(capabilities.heldBack.find((item) => item.id === fixture.formId)?.status).toBe("owner_confirmed");
      expect(capabilities.published.find((item) => item.id === fixture.readId)?.status).toBe("discovered");

      const manifest = JSON.parse(await readFile(join(fixture.dir, "agent-manifest.json"), "utf8")) as {
        xvois: { heldBack: Array<{ id: string; status: string }> };
      };
      expect(manifest.xvois.heldBack.find((item) => item.id === fixture.formId)?.status).toBe("owner_confirmed");

      const approvals = JSON.parse(await readFile(join(fixture.dir, "owner-approvals.json"), "utf8")) as Array<{
        capabilityId: string;
        approval: { owner: string };
      }>;
      expect(approvals).toHaveLength(1);
      expect(approvals[0]?.capabilityId).toBe(fixture.formId);
      expect(approvals[0]?.approval.owner).toBe("Ada");
      expect(await readFile(join(fixture.dir, "discovery.json"), "utf8")).toBe(fixture.discoveryContent);
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it("can mark a confirmed low-risk capability as approval-required before verification", async () => {
    const fixture = await writeFixtureBundle();
    try {
      const domainVerification = await verifyWellKnownDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        now: NOW,
        fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${TOKEN}` }),
      });
      const capabilityBefore = discoverCapabilities([extractPage(HTML, SITE_URL)], NOW).capabilities.find(
        (item) => item.id === fixture.readId,
      );
      if (!capabilityBefore) throw new Error("fixture read missing");
      const approval = createOwnerApproval({
        capability: capabilityBefore,
        siteUrl: SITE_URL,
        owner: "Ada",
        domainVerification,
        now: NOW,
        requiresApproval: true,
      });
      const confirmed = await approveBundleCapability({
        bundleDir: fixture.dir,
        capabilityId: fixture.readId,
        owner: "Ada",
        domainVerification,
        now: NOW,
        requiresApproval: true,
      });
      expect(confirmed.capability.status).toBe("owner_confirmed");
      expect(confirmed.capability.permissions.every((permission) => permission.requiresApproval)).toBe(true);
      expect(confirmed.approval.capabilityFingerprint).toBe(approval.capabilityFingerprint);

      const verified = await verifyCapability(confirmed.capability, async () => ({ passed: true, note: "Read worked." }), NOW);
      expect(verified.capability.status).toBe("verified");
      expect(publishGate(verified.capability).ok).toBe(true);
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });

  it("leaves bundle files untouched when the domain record or capability is invalid", async () => {
    const fixture = await writeFixtureBundle();
    try {
      const beforeCapabilities = await readFile(join(fixture.dir, "capabilities.json"), "utf8");
      const beforeManifest = await readFile(join(fixture.dir, "agent-manifest.json"), "utf8");
      const wrongDomain = await verifyWellKnownDomain({
        siteUrl: "https://other.example/",
        token: TOKEN,
        now: NOW,
        fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${TOKEN}` }),
      });
      await expect(
        approveBundleCapability({
          bundleDir: fixture.dir,
          capabilityId: fixture.formId,
          owner: "Ada",
          domainVerification: wrongDomain,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "OWNER_APPROVAL_INVALID" });
      expect(await readFile(join(fixture.dir, "capabilities.json"), "utf8")).toBe(beforeCapabilities);
      expect(await readFile(join(fixture.dir, "agent-manifest.json"), "utf8")).toBe(beforeManifest);

      const validDomain = await verifyWellKnownDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        now: NOW,
        fetchText: async () => ({ status: 200, text: `xvois-domain-verification=${TOKEN}` }),
      });
      await expect(
        approveBundleCapability({
          bundleDir: fixture.dir,
          capabilityId: "does_not_exist",
          owner: "Ada",
          domainVerification: validDomain,
          now: NOW,
        }),
      ).rejects.toMatchObject({ code: "CAPABILITY_NOT_FOUND" });
    } finally {
      await rm(fixture.dir, { recursive: true, force: true });
    }
  });
});
