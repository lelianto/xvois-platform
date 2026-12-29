import { transitionStatus, type CapabilityDefinition, type EvidenceReference } from "@xvois/compiler";

export interface VerificationCheck {
  passed: boolean;
  note: string;
  locator?: string;
  url?: string;
}

export type CapabilityTester = (capability: CapabilityDefinition) => Promise<VerificationCheck>;

export interface VerificationOutcome {
  capability: CapabilityDefinition;
  passed: boolean;
  note: string;
}

const TESTABLE_STATUSES: ReadonlyArray<CapabilityDefinition["status"]> = ["discovered", "draft", "owner_confirmed"];

/**
 * Runs a test against a candidate capability and records the outcome as evidence.
 * Passing moves the capability through draft -> testing -> verified.
 * Failing sends it to needs_review. A test is the only path to "verified".
 * Other statuses are returned unchanged and no test runs.
 */
export async function verifyCapability(
  capability: CapabilityDefinition,
  tester: CapabilityTester,
  now: string = new Date().toISOString(),
): Promise<VerificationOutcome> {
  if (!TESTABLE_STATUSES.includes(capability.status)) {
    return { capability, passed: false, note: `Status "${capability.status}" cannot be tested.` };
  }
  const draft = capability.status === "discovered" ? transitionStatus(capability, "draft") : capability;
  const testing = draft.status === "testing" ? draft : transitionStatus(draft, "testing");

  let check: VerificationCheck;
  try {
    check = await tester(testing);
  } catch (error) {
    check = { passed: false, note: error instanceof Error ? error.message : "Test threw an error." };
  }

  const evidence: EvidenceReference = {
    type: "test",
    note: check.note,
    observedAt: now,
    ...(check.locator ? { locator: check.locator } : {}),
    ...(check.url ? { url: check.url } : {}),
  };
  const nextStatus = check.passed ? "verified" : "needs_review";
  return {
    capability: transitionStatus({ ...testing, evidence: [...testing.evidence, evidence] }, nextStatus),
    passed: check.passed,
    note: check.note,
  };
}
