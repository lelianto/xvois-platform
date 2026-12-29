import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { verifyCompact } from "@xvois/trust";
import { hashArguments, verifyConsent } from "../../../examples/verify-consent.mjs";
import { startControlServer } from "../src/index.js";
import { bundleFiles, formCapability, removeTempDirs, tempDir } from "./harness.js";

// biome-ignore lint/suspicious/noExplicitAny: response bodies are checked by the assertions.
type Json = any;

interface SellerCall {
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  removeTempDirs();
});

/** A real seller site on this machine: it proves its domain and receives actions. */
async function startSeller(
  onAction: (call: SellerCall, response: ServerResponse) => void,
): Promise<{ origin: string; calls: SellerCall[]; proof: { content: string } }> {
  const calls: SellerCall[] = [];
  const proof = { content: "" };
  const server: Server = createServer((request, response) => {
    if (request.url === "/.well-known/xvois-domain-verification.txt") {
      response.end(proof.content);
      return;
    }
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const call = { headers: request.headers, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> };
      calls.push(call);
      onAction(call, response);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => {
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, proof };
}

function client(base: string, token: string) {
  return async (method: string, path: string, body?: unknown): Promise<{ status: number; data: Json }> => {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
}

async function installSite(owner: ReturnType<typeof client>, { origin, proof }: Awaited<ReturnType<typeof startSeller>>): Promise<string> {
  const capability = formCapability({}, `${origin}/`);
  proof.content = (await owner("POST", "/api/domains/challenge", { siteUrl: origin })).data.wellKnownContent;
  for (const [path, body] of [
    ["/api/bundles", { files: bundleFiles([capability], `${origin}/`) }],
    ["/api/domains/verify", { siteUrl: origin }],
    ["/api/handlers", { capabilityId: capability.id, url: `${origin}/book`, owner: "Ada" }],
  ] as const) {
    const result = await owner("POST", path, body);
    expect(result.status, JSON.stringify(result.data)).toBe(200);
  }
  return capability.id;
}

/** Runs the real `xvois control-plane` command in its own process. */
async function startCli(dataDir: string): Promise<{ child: ChildProcess; base: string; ownerToken: string; agentToken: string }> {
  // `--port 0` is not supported by the command, so a free port is picked here.
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = (probe.address() as AddressInfo).port;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "apps/cli/src/main.ts", "control-plane", "--data-dir", dataDir, "--port", String(port), "--allow-loopback"],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
  );
  cleanups.push(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGKILL");
    await once(child, "exit");
  });
  let output = "";
  child.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("Press Ctrl+C")) resolve();
    });
    child.once("exit", (code) => reject(new Error(`control-plane exited with ${code}: ${output}`)));
  });
  const find = (pattern: RegExp) => pattern.exec(output)?.[1] ?? "";
  return {
    child,
    base: find(/XVOIS control plane: (\S+)/),
    ownerToken: find(/Owner token[^:]*: (\S+)/),
    agentToken: find(/Agent token[^:]*: (\S+)/),
  };
}

const args = { name: "Ada", nights: 2 };

describe("consent from request to receipt, over HTTP", () => {
  it("lets a seller check the token with its pinned key and nothing from XVOIS", async () => {
    const control = await startControlServer({ dataDir: tempDir(), port: 0, allowLoopback: true });
    cleanups.push(() => control.close());
    const boot = control.controlPlane.bootstrapWorkspace("Seller");
    const owner = client(control.url, boot.ownerToken);
    const agent = client(control.url, boot.agentToken);
    const publicKey = (await owner("GET", "/api/signing-keys")).data.keys[0].publicKey as string;

    const refusals: string[] = [];
    const seller = await startSeller(({ headers, body }, response) => {
      const check = (override: object) =>
        verifyConsent(headers["x-xvois-consent"] as string, {
          publicKey,
          url: `${seller.origin}/book`,
          method: "POST",
          idempotencyKey: headers["idempotency-key"] as string,
          body,
          ...override,
        });
      for (const override of [
        { body: { ...body, arguments: { name: "Mallory", nights: 2 } } },
        { url: `${seller.origin}/refund` },
        { idempotencyKey: "task_other:0" },
        { now: Date.now() + 3_600_000 },
        { publicKey: Buffer.alloc(32, 7).toString("base64url") },
      ]) {
        try {
          check(override);
        } catch (error) {
          refusals.push((error as Error).message);
        }
      }
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ booked: true, consentId: check({}).consentId }));
    });
    const capabilityId = await installSite(owner, seller);

    const started = await agent("POST", "/api/tasks", { steps: [{ capabilityId, args }], requestedBy: "owner" });
    expect(started.data.status).toBe("awaiting_consent");
    expect(seller.calls).toHaveLength(0);
    const consentId = started.data.pendingConsent.id as string;
    expect((await agent("POST", `/api/consents/${consentId}/approve`, {})).status).toBe(403);

    const approved = await owner("POST", `/api/consents/${consentId}/approve`, { onBehalfOf: "Ada" });
    expect(approved.data.status).toBe("completed");
    expect(seller.calls).toHaveLength(1);
    expect(refusals).toEqual([
      expect.stringContaining("argsHash"),
      expect.stringContaining("url"),
      expect.stringContaining("idempotencyKey"),
      expect.stringContaining("expired"),
      expect.any(String),
    ]);

    const receipt = approved.data.receipts[0];
    expect(receipt.bodyPreview).toContain(consentId);
    expect(receipt.consentToken).toBe(seller.calls[0]?.headers["x-xvois-consent"]);
    const signed = verifyCompact(receipt.token, publicKey);
    expect(signed.valid && signed.payload).toMatchObject({ typ: "xvois-action-receipt", consentId, argsHash: hashArguments(args) });

    const audit = (await owner("GET", "/api/audit")).data.audit as Array<{ action: string; actor: string }>;
    expect(audit.find((entry) => entry.action === "task.created")?.actor).toBe("agent");
    expect(audit.find((entry) => entry.action === "consent.approved")?.actor).toBe("owner");
  });
});

describe("a handler that answers too late", () => {
  it("is reported as an unknown outcome over HTTP", async () => {
    const control = await startControlServer({
      dataDir: tempDir(),
      port: 0,

      allowLoopback: true,
      handlerTimeoutMs: 200,
    });
    cleanups.push(() => control.close());
    const boot = control.controlPlane.bootstrapWorkspace("Slow seller");
    const owner = client(control.url, boot.ownerToken);
    // The seller receives the action and never answers.
    const seller = await startSeller(() => undefined);
    const capabilityId = await installSite(owner, seller);
    const started = await owner("POST", "/api/tasks", { steps: [{ capabilityId, args }] });
    const approved = await owner("POST", `/api/consents/${started.data.pendingConsent.id}/approve`, {});
    expect(approved.status).toBe(200);
    expect(approved.data).toMatchObject({ status: "outcome_unknown", error: { code: "OUTCOME_UNVERIFIED" }, receipts: [] });
    expect(seller.calls).toHaveLength(1);
  });
});

describe("a control plane process that dies", () => {
  it("reports an unknown outcome after a kill in the middle of a step, and never calls the handler again", async () => {
    const dataDir = tempDir();
    const first = await startCli(dataDir);
    // The handler has received the action. The process dies before it can hear the answer.
    const seller = await startSeller(() => first.child.kill("SIGKILL"));
    const owner = client(first.base, first.ownerToken);
    const capabilityId = await installSite(owner, seller);
    const step = { capabilityId, args };
    const started = await client(first.base, first.agentToken)("POST", "/api/tasks", { steps: [step, step], idempotencyKey: "order-1" });
    const taskId = started.data.id as string;

    const exit = once(first.child, "exit");
    await expect(owner("POST", `/api/consents/${started.data.pendingConsent.id}/approve`, {})).rejects.toThrow();
    await exit;
    expect(seller.calls).toHaveLength(1);

    const second = await startCli(dataDir);
    expect(second.ownerToken).toBe("");
    const ownerAgain = client(second.base, first.ownerToken);
    const listed = (await ownerAgain("GET", "/api/tasks")).data.tasks;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: taskId, status: "outcome_unknown", error: { code: "OUTCOME_UNVERIFIED" }, receipts: [] });
    expect(listed[0].steps.map((item: { status: string }) => item.status)).toEqual(["outcome_unknown", "pending"]);
    const consent = (await ownerAgain("GET", `/api/consents/${started.data.pendingConsent.id}`)).data;
    expect(consent).toMatchObject({ status: "approved", decidedBy: "owner" });
    expect(consent.token).toBe(seller.calls[0]?.headers["x-xvois-consent"]);
    const audit = (await ownerAgain("GET", "/api/audit")).data.audit as Array<{ action: string; actor: string }>;
    expect(audit[0]).toMatchObject({ action: "step.outcome_unknown", actor: "system" });

    // Neither a second approval nor the same idempotency key starts it again.
    expect((await ownerAgain("POST", `/api/consents/${started.data.pendingConsent.id}/approve`, {})).status).toBe(409);
    const repeated = await client(second.base, first.agentToken)("POST", "/api/tasks", { steps: [step, step], idempotencyKey: "order-1" });
    expect(repeated.data).toMatchObject({ id: taskId, status: "outcome_unknown" });
    expect(seller.calls).toHaveLength(1);
  }, 45_000);

  it("keeps every task when two processes write to one data directory at the same time", async () => {
    const dataDir = tempDir();
    const first = await startCli(dataDir);
    const second = await startCli(dataDir);
    const seller = await startSeller((_call, response) => response.end("ok"));
    const capabilityId = await installSite(client(first.base, first.ownerToken), seller);
    const agents = [client(first.base, first.agentToken), client(second.base, first.agentToken)];
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) => agents[index % 2]!("POST", "/api/tasks", { steps: [{ capabilityId, args }] })),
    );
    expect(results.map((item) => item.status)).toEqual(Array(20).fill(200));
    for (const agent of agents) {
      const ids = ((await agent("GET", "/api/tasks")).data.tasks as Array<{ id: string }>).map((task) => task.id);
      expect(ids.sort()).toEqual(results.map((item) => item.data.id as string).sort());
    }
  }, 45_000);
});
