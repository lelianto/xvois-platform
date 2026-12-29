import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGuardedFetchText } from "@xvois/trust";
import { ControlPlane, startControlServer } from "../src/index.js";
import { removeTempDirs, tempDir } from "./harness.js";

const TOKEN = "xvois-token-0123456789abcdef";
const FILE = `xvois-domain-verification=${TOKEN}`;

let site: Server;
let port = 0;
let body = FILE;

beforeEach(async () => {
  body = FILE;
  site = createServer((request, response) => {
    if (request.url === "/moved") response.writeHead(302, { location: "/file" }).end();
    else response.end(body);
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  port = (site.address() as AddressInfo).port;
});

afterEach(() => new Promise((resolve) => site.close(resolve)));

describe("domain verification fetch", () => {
  it("connects to the checked address when DNS changes before the connection", async () => {
    const answers = ["127.0.0.1", "127.0.0.2"];
    const fetchText = createGuardedFetchText({ allowLoopback: true, resolver: async () => [answers.shift() ?? "127.0.0.2"] });
    expect(await fetchText(`http://rebind.invalid:${port}/file`)).toEqual({ status: 200, text: FILE });
    expect(answers).toEqual(["127.0.0.2"]);
  });

  it("does not follow redirects, caps the file, and blocks loopback by default", async () => {
    const fetchText = createGuardedFetchText({ allowLoopback: true });
    expect((await fetchText(`http://127.0.0.1:${port}/moved`)).status).toBe(302);
    body = "x".repeat(20_000);
    // A site that answers every address with a full page has no token there. It is not down.
    expect(await fetchText(`http://127.0.0.1:${port}/file`)).toEqual({ status: 200, text: "" });
    await expect(createGuardedFetchText()(`http://127.0.0.1:${port}/file`)).rejects.toMatchObject({ code: "BLOCKED_URL" });
  });

  it("is what the control server uses", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "xvois-domain-fetch-"));
    const server = await startControlServer({ dataDir, port: 0, allowLoopback: true, domainToken: () => TOKEN });
    try {
      const workspace = server.controlPlane.bootstrapWorkspace("Domain test");
      const auth = server.controlPlane.authenticate(workspace.ownerToken);
      if (!auth) throw new Error("bootstrap token was refused");
      const input = { siteUrl: `http://127.0.0.1:${port}/`, token: TOKEN };
      expect((await server.controlPlane.verifyDomain(auth, input)).domain).toBe("127.0.0.1");
      body = "x".repeat(20_000);
      await expect(server.controlPlane.verifyDomain(auth, input)).rejects.toMatchObject({
        details: { problem: "FILE_WRONG_CONTENT" },
      });
    } finally {
      await server.close();
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
});

describe("domain token of a workspace", () => {
  it("is of no use to another workspace that read it from public DNS", async () => {
    const dataDir = tempDir();
    let published = "";
    const cp = new ControlPlane({ dataDir, fetchText: async () => ({ status: 200, text: published }) });
    try {
      const [owner, other] = ["Owner", "Other"].map((name) => cp.authenticate(cp.bootstrapWorkspace(name).ownerToken));
      if (!owner || !other) throw new Error("bootstrap token was refused");
      const siteUrl = "https://hotel.example/";
      const { token, wellKnownContent } = cp.domainChallenge(owner, siteUrl);
      published = wellKnownContent;
      await expect(cp.verifyDomain(other, { siteUrl, token })).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
      await expect(cp.verifyDomain(other, { siteUrl })).rejects.toMatchObject({ code: "DOMAIN_VERIFICATION_FAILED" });
      expect(await cp.verifyDomain(owner, { siteUrl })).toMatchObject({ domain: "hotel.example" });
    } finally {
      removeTempDirs();
    }
  });
});
