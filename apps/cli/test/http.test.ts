import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { isAllowedOrigin } from "../src/http.js";

function mockRequest(origin: string | undefined, host: string | undefined): IncomingMessage {
  return {
    headers: {
      ...(origin ? { origin } : {}),
      ...(host ? { host } : {}),
    },
  } as unknown as IncomingMessage;
}

describe("isAllowedOrigin", () => {
  it("allows requests without an Origin header", () => {
    expect(isAllowedOrigin(mockRequest(undefined, "127.0.0.1:4173"))).toBe(true);
  });

  it("allows loopback same-origin browser requests", () => {
    expect(isAllowedOrigin(mockRequest("http://127.0.0.1:4173", "127.0.0.1:4173"))).toBe(true);
  });

  it("rejects DNS-rebinding Host and Origin pairs on non-loopback hostnames", () => {
    expect(isAllowedOrigin(mockRequest("http://evil.example:4173", "evil.example:4173"))).toBe(false);
  });

  it("allows explicitly configured origins", () => {
    expect(isAllowedOrigin(mockRequest("http://192.168.1.10:4173", "192.168.1.10:4173"), ["http://192.168.1.10:4173"])).toBe(true);
  });

  it("rejects mismatched Origin and Host", () => {
    expect(isAllowedOrigin(mockRequest("http://127.0.0.1:4173", "localhost:4173"))).toBe(false);
  });
});
