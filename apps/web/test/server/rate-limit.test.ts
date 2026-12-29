import { describe, expect, it } from "vitest";
import { clientAddress, createRateLimit } from "@/lib/server/rate-limit";

const from = (forwarded?: string) => clientAddress(new Headers(forwarded ? { "x-forwarded-for": forwarded } : {}));

describe("who a request counts for", () => {
  it("takes the address that Cloud Run saw, not the one that the client claims", () => {
    expect(from("1.1.1.1, 9.9.9.9")).toBe("9.9.9.9");
    expect(from()).toBe("unknown");
  });

  it("counts a whole IPv6 network as one client, because one person can use all of its addresses", () => {
    const limit = createRateLimit({ perClient: 2, total: 100, windowMs: 60_000, now: () => 0 });
    const waits = ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:db8:1:2:ffff::3"].map((address) => limit(from(address)));
    expect(waits).toEqual([0, 0, 60]);
    expect(limit(from("2001:db8:1:3::1"))).toBe(0);
  });
});
