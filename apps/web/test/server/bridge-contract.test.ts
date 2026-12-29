import { describe, expect, it } from "vitest";
import manifest from "../../public/agent-manifest.json";
import network from "../../public/xvois_com.network.json";

describe("the published cross-site quote action", () => {
  it("links a bridge and makes the action discoverable on the front agent", () => {
    expect(manifest.actions).toMatchObject({
      bridge: "./bridge/action-bridge.html",
      agentTools: expect.arrayContaining(["request_quote"]),
    });
    expect(network.tools.find(({ name }) => name === manifest.front_man)?.tools).toContain("website_request_quote");
  });
});
