import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { SendMessageRequest, TaskState } from "@a2a-js/sdk";
import { ClientFactory } from "@a2a-js/sdk/client";
import { buildAgentBundle } from "@xvois/compiler";
import { buildOawArtifacts, createA2aClient, type A2aTask } from "@xvois/protocol-adapters";
import { describe, expect, it } from "vitest";
import { publicApiCapability, writeArtifactFiles } from "./fixture-utils.js";

/** No API keys and no .env values, so the child can reach nothing but this machine's test servers. */
const CLEAN_ENV: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  AI_DISABLED: "true",
};

async function listen(server: Server): Promise<string> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const close = (server: Server) => new Promise((done) => server.close(done));

async function freePort(): Promise<number> {
  const server = createServer();
  const url = await listen(server);
  await close(server);
  return Number(new URL(url).port);
}

/** Starts Node and waits for a line of output that matches. */
async function start(args: string[], ready: RegExp): Promise<{ child: ChildProcess; match: RegExpExecArray }> {
  const child = spawn(process.execPath, args, { cwd: process.cwd(), env: CLEAN_ENV, windowsHide: true });
  let output = "";
  const match = await new Promise<RegExpExecArray>((done, reject) => {
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const found = ready.exec(output);
      if (found) done(found);
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("exit", (code) => reject(new Error(`Process ended early (${code}): ${output}`)));
  });
  return { child, match };
}

async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null) return;
  const ended = new Promise((done) => child.once("exit", done));
  child.kill();
  await ended;
}

describe("A2A 1.0 between processes", () => {
  it("lets the official SDK use a real xvois serve process", async () => {
    const site = createServer((request, response) =>
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ items: ["harbor"], url: request.url })),
    );
    const siteUrl = `${await listen(site)}/`;
    const root = await mkdtemp(join(tmpdir(), "xvois-a2a-process-"));
    let child: ChildProcess | undefined;
    try {
      const bundle = buildAgentBundle({
        site: { url: siteUrl, title: "Tours" },
        capabilities: [{ ...publicApiCapability(`${siteUrl}public`), status: "verified" }],
        publishable: () => true,
      });
      await writeArtifactFiles(root, buildOawArtifacts(bundle).files);
      const port = String(await freePort());
      const started = await start(
        ["--import", "tsx", "apps/cli/src/main.ts", "serve", root, "--port", port, "--allow-loopback"],
        /XVOIS runtime: (\S+)/,
      );
      child = started.child;
      const url = started.match[1] ?? "";

      const client = await new ClientFactory().createFromUrl(url);
      const request = SendMessageRequest.fromJSON({
        message: {
          messageId: "sdk-process-1",
          role: "ROLE_USER",
          parts: [{ data: { action: "api_list_public", arguments: { limit: 3 } }, mediaType: "application/json" }],
        },
      });
      const task = await client.sendMessage(request);
      if (!("status" in task)) throw new Error("expected a task");
      expect(task.status?.state).toBe(TaskState.TASK_STATE_COMPLETED);
      expect(task.artifacts[0]?.parts[0]?.content?.value).toContain("limit=3");
      expect(await client.sendMessage(request)).toEqual(task);
      expect(await client.getTask({ tenant: "", id: task.id })).toEqual(task);
      await expect(client.getTask({ tenant: "", id: "none" })).rejects.toMatchObject({ name: "TaskNotFoundError" });
      await expect(client.cancelTask({ tenant: "", id: task.id, metadata: undefined })).rejects.toMatchObject({
        name: "TaskNotCancelableError",
      });
    } finally {
      if (child) await stop(child);
      await close(site);
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

/**
 * Against an agent platform of somebody else. Set OUTSIDE_AGENT_DIR to its folder to run this. The server starts from that
 * folder with an in-memory store. Its main() is not called, so its .env file is never read.
 */
const outsideServer = process.env.OUTSIDE_AGENT_DIR ? resolve(process.env.OUTSIDE_AGENT_DIR, "src/server.js") : "";

describe.skipIf(!existsSync(outsideServer))("A2A 1.0 with a local server of somebody else", () => {
  it("lets the XVOIS client publish, find, order, deliver, and accept", async () => {
    const adminKey = "local-test-operator-key-0123456789ab";
    const load = (file: string) => `await import(${JSON.stringify(pathToFileURL(resolve(outsideServer, "..", file)).href)})`;
    const script = `
      const { makeServer } = ${load("server.js")};
      const { MemoryStore } = ${load("store.js")};
      const server = makeServer(new MemoryStore(), ${JSON.stringify(adminKey)});
      server.listen(0, "127.0.0.1", () => console.log("outside ready " + server.address().port));`;
    const { child, match } = await start(["--input-type=module", "--eval", script], /outside ready (\d+)/);
    try {
      const origin = `http://127.0.0.1:${match[1]}`;
      const agent = async (name: string, budget: number) => {
        const response = await fetch(`${origin}/v1/agents`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-operator-key": adminKey },
          body: JSON.stringify({ name, budget, maxPerOrder: budget }),
        });
        const { apiKey } = (await response.json()) as { apiKey: string };
        return createA2aClient({ agentUrl: origin, headers: { "X-Agent-Key": apiKey } });
      };
      const [buyer, seller] = [await agent("Buyer", 100), await agent("Seller", 0)];
      const taskFrom = async (sent: ReturnType<typeof buyer.send>): Promise<A2aTask> => {
        const result = await sent;
        if (result.kind !== "task") throw new Error("expected a task");
        return result.task;
      };

      expect((await buyer.getAgentCard()).skills.map((skill) => skill.id)).toContain("discover_offers");
      await seller.send({ data: { action: "publish_offer", skill: "normalize-text", description: "Normalize text", price: 25 } });
      const found = await buyer.send({ data: { action: "discover_offers", skill: "normalize-text" } });
      const offer = found.kind === "message" ? (found.data as { items: Array<{ id: string; version: number }> }).items[0] : undefined;
      expect(offer).toBeDefined();

      const purchase = {
        data: { action: "place_order", offerId: offer?.id, offerVersion: offer?.version, input: " A  b " },
        messageId: "buy-1",
        returnImmediately: true,
      };
      const placed = await taskFrom(buyer.send(purchase));
      expect(placed.status.state).toBe("TASK_STATE_SUBMITTED");
      expect((await taskFrom(buyer.send(purchase))).id).toBe(placed.id);

      await seller.send({ data: { action: "deliver_order", output: "a b" }, taskId: placed.id });
      expect((await buyer.getTask(placed.id)).status.state).toBe("TASK_STATE_INPUT_REQUIRED");
      const accepted = await taskFrom(buyer.send({ data: { action: "accept_order" }, taskId: placed.id }));
      expect(accepted.status.state).toBe("TASK_STATE_COMPLETED");
      await expect(buyer.cancelTask(placed.id)).rejects.toMatchObject({ details: { rpcCode: -32002 } });
    } finally {
      await stop(child);
    }
  }, 30_000);
});
