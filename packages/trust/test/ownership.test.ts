import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { discoverCapabilities, extractPage, type CapabilityDefinition } from "@xvois/compiler";
import {
  capabilityFingerprint,
  createDomainChallenge,
  createOwnerApproval,
  domainVerificationEvidence,
  hashVerificationToken,
  ownerConfirmCapability,
  parseSiteDomain,
  parseDomainVerificationRecord,
  publishGate,
  verifyCapability,
  verifyDnsTxtDomain,
  verifyOwnerApproval,
  verifyWellKnownDomain,
} from "../src/index.js";

const NOW = "2026-01-01T00:00:00.000Z";
const TOKEN = "xvois-token-0123456789abcdef";
const SITE_URL = "https://hotel.example/";
const HTML = `<html><head><title>Hotel</title></head><body><h1>Hotel</h1><p>Rooms from 80 USD.</p>
<form action="/book" method="post"><input name="name"></form></body></html>`;

function candidates(): CapabilityDefinition[] {
  return discoverCapabilities([extractPage(HTML, SITE_URL)], NOW).capabilities;
}

function readCapability(): CapabilityDefinition {
  const candidate = candidates().find((item) => item.id === "read_site_overview");
  if (!candidate) throw new Error("fixture read capability missing");
  return candidate;
}

async function domainRecord(domain = "hotel.example") {
  return verifyWellKnownDomain({
    siteUrl: `https://${domain}/`,
    token: TOKEN,
    fetchText: async (url) => {
      expect(url).toBe(`https://${domain}/.well-known/xvois-domain-verification.txt`);
      return { status: 200, text: `xvois-domain-verification=${TOKEN}\n` };
    },
    now: NOW,
  });
}

const answers = (...values: string[]) => ({ agreed: values, seen: values });

describe("domain verification", () => {
  it("builds deterministic challenge descriptors for both methods", () => {
    const wellKnown = createDomainChallenge(SITE_URL, { token: TOKEN, method: "well-known" });
    expect(wellKnown).toEqual({
      domain: "hotel.example",
      method: "well-known",
      token: TOKEN,
      wellKnownPath: "/.well-known/xvois-domain-verification.txt",
      wellKnownContent: `xvois-domain-verification=${TOKEN}`,
      dnsRecordName: "_xvois-challenge.hotel.example",
      dnsRecordValue: `xvois-verification=${TOKEN}`,
    });
    const generated = createDomainChallenge(SITE_URL, { method: "dns-txt" });
    expect(generated.domain).toBe("hotel.example");
    expect(generated.method).toBe("dns-txt");
    expect(generated.token).toMatch(/^[0-9a-f]{32,}$/);
    expect(() => createDomainChallenge(SITE_URL, { token: "short" })).toThrow(/token/i);
    expect(() => parseSiteDomain("ftp://hotel.example/")).toThrow(/http/i);
  });

  it("verifies a well-known verification file and hashes the token", async () => {
    const record = await domainRecord();
    expect(record).toEqual({
      domain: "hotel.example",
      method: "well-known",
      tokenHash: createHash("sha256").update(TOKEN).digest("hex"),
      verifiedAt: NOW,
    });
    expect(hashVerificationToken(TOKEN)).toBe(record.tokenHash);
    expect(parseDomainVerificationRecord(record)).toEqual(record);
  });

  it("rejects missing, mismatched, or failed well-known verification", async () => {
    const base = { siteUrl: SITE_URL, token: TOKEN, now: NOW };
    await expect(
      verifyWellKnownDomain({ ...base, fetchText: async () => ({ status: 404, text: `xvois-domain-verification=${TOKEN}` }) }),
    ).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
    await expect(
      verifyWellKnownDomain({ ...base, fetchText: async () => ({ status: 200, text: "xvois-domain-verification=other-token-123456" }) }),
    ).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
    await expect(
      verifyWellKnownDomain({ ...base, token: "bad", fetchText: async () => ({ status: 200, text: "" }) }),
    ).rejects.toMatchObject({
      code: "DOMAIN_VERIFICATION_FAILED",
    });
    await expect(
      verifyWellKnownDomain({
        ...base,
        fetchText: async () => {
          throw new Error("network down");
        },
      }),
    ).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
    expect(() =>
      parseDomainVerificationRecord({ domain: "hotel.example", method: "well-known", tokenHash: "abc", verifiedAt: NOW }),
    ).toThrow();
  });

  it("verifies a DNS TXT record", async () => {
    const names: string[] = [];
    const record = await verifyDnsTxtDomain({
      siteUrl: SITE_URL,
      token: TOKEN,
      now: NOW,
      lookupTxt: async (name) => {
        names.push(name);
        return answers(`xvois-verification=${TOKEN}`, "unrelated=1");
      },
    });
    expect(names).toEqual(["_xvois-challenge.hotel.example"]);
    expect(record).toEqual({
      domain: "hotel.example",
      method: "dns-txt",
      tokenHash: hashVerificationToken(TOKEN),
      verifiedAt: NOW,
    });

    await expect(
      verifyDnsTxtDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        now: NOW,
        lookupTxt: async () => answers("xvois-verification=wrong-token-12345"),
      }),
    ).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
    await expect(
      verifyDnsTxtDomain({
        siteUrl: SITE_URL,
        token: TOKEN,
        now: NOW,
        lookupTxt: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
  });

  it("turns a domain record into owner evidence", async () => {
    const evidence = domainVerificationEvidence(await domainRecord(), SITE_URL);
    expect(evidence).toMatchObject({ type: "owner", url: SITE_URL, observedAt: NOW });
    expect(evidence.note).toContain("hotel.example");
    expect(evidence.note).toContain("well-known");
    expect(evidence.note).not.toContain(TOKEN);
  });
});

describe("owner approval flow", () => {
  it("fingerprints the stable capability definition, ignoring status and evidence churn", () => {
    const capability = readCapability();
    const reversed = Object.fromEntries(Object.entries(capability).reverse()) as CapabilityDefinition;
    expect(capabilityFingerprint(reversed)).toBe(capabilityFingerprint(capability));
    const withDifferentStatus: CapabilityDefinition = {
      ...capability,
      status: "verified",
      evidence: [...capability.evidence, { type: "test", note: "tested", observedAt: NOW }],
    };
    expect(capabilityFingerprint(withDifferentStatus)).toBe(capabilityFingerprint(capability));
    expect(capabilityFingerprint({ ...capability, description: "Changed." })).not.toBe(capabilityFingerprint(capability));
  });

  it("creates an approval bound to the capability, version, fingerprint, and verified domain", async () => {
    const capability = readCapability();
    const approval = createOwnerApproval({
      capability,
      siteUrl: SITE_URL,
      owner: "Ada",
      domainVerification: await domainRecord(),
      now: NOW,
      expiresAt: "2026-02-01T00:00:00.000Z",
      requiresApproval: true,
      note: "Reviewed the handler.",
    });
    expect(approval).toMatchObject({
      capabilityId: "read_site_overview",
      capabilityVersion: capability.version,
      capabilityFingerprint: capabilityFingerprint(capability),
      domain: "hotel.example",
      owner: "Ada",
      approvedAt: NOW,
      expiresAt: "2026-02-01T00:00:00.000Z",
      requiresApproval: true,
      note: "Reviewed the handler.",
    });
    const record = await domainRecord();
    expect(() => createOwnerApproval({ capability, siteUrl: SITE_URL, owner: "  ", domainVerification: record, now: NOW })).toThrow(
      /owner/i,
    );
  });

  it("rejects approval creation when the domain record is from another domain or malformed", async () => {
    const capability = readCapability();
    const otherRecord = await domainRecord("other.example");
    expect(() => createOwnerApproval({ capability, siteUrl: SITE_URL, owner: "Ada", domainVerification: otherRecord, now: NOW })).toThrow(
      /domain/i,
    );
    expect(() =>
      createOwnerApproval({
        capability,
        siteUrl: SITE_URL,
        owner: "Ada",
        domainVerification: { domain: "hotel.example", method: "well-known", tokenHash: "bad", verifiedAt: NOW },
        now: NOW,
      }),
    ).toThrow(/verification/i);
  });

  it("holds for a year at most", async () => {
    const domainVerification = await domainRecord();
    const until = (days: number) =>
      createOwnerApproval({
        capability: readCapability(),
        siteUrl: SITE_URL,
        owner: "Ada",
        domainVerification,
        now: NOW,
        expiresAt: new Date(Date.parse(NOW) + days * 86_400_000).toISOString(),
      });
    expect(until(365).expiresAt).toBeDefined();
    expect(() => until(366)).toThrow(/365 days/);
  });

  it("verifies approvals and reports every mismatch reason", async () => {
    const capability = readCapability();
    const approval = createOwnerApproval({
      capability,
      siteUrl: SITE_URL,
      owner: "Ada",
      domainVerification: await domainRecord(),
      now: NOW,
      expiresAt: "2026-02-01T00:00:00.000Z",
    });
    expect(verifyOwnerApproval(approval, { capability, siteUrl: SITE_URL, now: NOW })).toEqual({ valid: true, reasons: [] });

    const changed: CapabilityDefinition = { ...capability, description: "Tampered." };
    const tampered = verifyOwnerApproval(approval, { capability: changed, siteUrl: SITE_URL, now: NOW });
    expect(tampered.valid).toBe(false);
    expect(tampered.reasons.join(" ")).toMatch(/fingerprint/i);

    const wrongDomain = verifyOwnerApproval(approval, { capability, siteUrl: "https://other.example/", now: NOW });
    expect(wrongDomain.valid).toBe(false);
    expect(wrongDomain.reasons.join(" ")).toMatch(/domain/i);

    const expired = verifyOwnerApproval(approval, { capability, siteUrl: SITE_URL, now: "2026-03-01T00:00:00.000Z" });
    expect(expired.valid).toBe(false);
    expect(expired.reasons.join(" ")).toMatch(/expired/i);

    const wrongVersion = verifyOwnerApproval({ ...approval, capabilityVersion: "9.9.9" }, { capability, siteUrl: SITE_URL, now: NOW });
    expect(wrongVersion.valid).toBe(false);
    expect(wrongVersion.reasons.join(" ")).toMatch(/version/i);
  });

  it("confirms a capability only after a valid approval and records owner evidence", async () => {
    const capability = readCapability();
    const approval = createOwnerApproval({
      capability,
      siteUrl: SITE_URL,
      owner: "Ada",
      domainVerification: await domainRecord(),
      now: NOW,
      requiresApproval: true,
    });
    const confirmed = ownerConfirmCapability(capability, approval, { siteUrl: SITE_URL, now: NOW });
    expect(confirmed.status).toBe("owner_confirmed");
    expect(confirmed.permissions.every((permission) => permission.requiresApproval)).toBe(true);
    const ownerEvidence = confirmed.evidence.find((item) => item.type === "owner");
    expect(ownerEvidence?.note).toContain("Ada");
    expect(ownerEvidence?.note).toContain("hotel.example");
    expect(ownerEvidence?.observedAt).toBe(NOW);

    const verified = await verifyCapability(confirmed, async () => ({ passed: true, note: "Tested." }), NOW);
    expect(verified.capability.status).toBe("verified");
    expect(publishGate(verified.capability).ok).toBe(true);

    const tampered = { ...capability, description: "Tampered." } as CapabilityDefinition;
    expect(() => ownerConfirmCapability(tampered, approval, { siteUrl: SITE_URL, now: NOW })).toThrow(/fingerprint/i);
    const verifiedApproval = createOwnerApproval({
      capability: verified.capability,
      siteUrl: SITE_URL,
      owner: "Ada",
      domainVerification: await domainRecord(),
      now: NOW,
    });
    expect(() => ownerConfirmCapability(verified.capability, verifiedApproval, { siteUrl: SITE_URL, now: NOW })).toThrow(/status/i);
  });

  it("requires owner confirmation evidence before publishing non-low-risk capabilities", async () => {
    const form = candidates().find((item) => item.invocation.kind === "site_action");
    if (!form) throw new Error("fixture form missing");
    const directlyVerified = (await verifyCapability(form, async () => ({ passed: true, note: "Handler responds." }), NOW)).capability;
    expect(directlyVerified.status).toBe("verified");
    const blocked = publishGate(directlyVerified);
    expect(blocked.ok).toBe(false);
    expect(blocked.reasons.join(" ")).toMatch(/owner/i);

    const approval = createOwnerApproval({
      capability: form,
      siteUrl: SITE_URL,
      owner: "Ada",
      domainVerification: await domainRecord(),
      now: NOW,
    });
    const confirmed = ownerConfirmCapability(form, approval, { siteUrl: SITE_URL, now: NOW });
    const verified = (await verifyCapability(confirmed, async () => ({ passed: true, note: "Handler responds." }), NOW)).capability;
    expect(publishGate(verified)).toEqual({ ok: true, reasons: [] });
  });
});
