import { describe, expect, it } from "vitest";
import { agentResources, clientDocumentsFromEnv } from "../../src/index.js";

describe("agent access settings", () => {
  it("names one address per resource", () => {
    expect(agentResources("https://xvois.com/")).toEqual(["https://xvois.com/mcp", "https://xvois.com/api/v1"]);
  });

  it("does not start with the switch for local clients where people really sign in", () => {
    const on = { XVOIS_OAUTH_LOCAL_CLIENTS: "1" };
    const refused = expect.objectContaining({ code: "CONFIG_ERROR" });
    expect(() => clientDocumentsFromEnv("https://xvois.com", on)).toThrow(refused);
    expect(() => clientDocumentsFromEnv("https://localhost.evil.example", on)).toThrow(refused);
    expect(() => clientDocumentsFromEnv("http://127.0.0.1:3000", { ...on, K_SERVICE: "web" })).toThrow(refused);
    expect(clientDocumentsFromEnv("http://127.0.0.1:3000", on)).toBeDefined();
    expect(clientDocumentsFromEnv("https://xvois.com", {})).toBeDefined();
  });
});
