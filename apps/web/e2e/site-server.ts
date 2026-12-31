import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer().once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });
}

export interface SiteServer {
  url: string;
  /** Everything the server wrote to its log, for checks that no secret is in it. */
  log(): string;
  stop(): Promise<void>;
  /** Starts it again on the same port with the same settings, like a new version of the service. */
  start(): Promise<void>;
}

/** Runs the production build of the site. `env` gets the address, because cards and cookies depend on it. */
export async function startSite(options: {
  root: string;
  host: "127.0.0.1" | "localhost";
  env: (url: string) => Record<string, string>;
  preload?: string;
}): Promise<SiteServer> {
  const { root } = options;
  if (!existsSync(resolve(root, "apps/web/.next/BUILD_ID"))) throw new Error("Build the site first: npm run build:web");
  const port = await freePort();
  const url = `http://${options.host}:${port}`;
  let child: ChildProcess | undefined;
  let log = "";

  async function stop(): Promise<void> {
    if (!child || child.exitCode !== null) return;
    const stopped = new Promise((done) => child?.once("exit", done));
    child.kill();
    await stopped;
  }

  async function start(): Promise<void> {
    // The server is started directly, so stopping this process stops the server itself.
    const startup = options.preload ? ["--import", options.preload] : [];
    const server = spawn(
      process.execPath,
      [...startup, resolve(root, "scripts/web-server.mjs"), "start", "-H", "127.0.0.1", "-p", String(port)],
      {
        cwd: resolve(root, "apps/web"),
        env: {
          ...process.env,
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          XVOIS_LOCAL_TOOLS: "",
          XVOIS_AGENT_MODEL: "",
          DEEPSEEK_API_KEY: "",
          XVOIS_PUBLIC_URL: url,
          ...options.env(url),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    child = server;
    const keep = (chunk: Buffer) => {
      log += chunk.toString();
    };
    server.stdout.on("data", keep);
    server.stderr.on("data", keep);
    const deadline = Date.now() + 40_000;
    for (;;) {
      if (server.exitCode !== null || Date.now() > deadline) {
        await stop();
        throw new Error(`The site did not start.\n${log}`);
      }
      const ready = await fetch(`http://127.0.0.1:${port}`).then(
        (response) => response.ok,
        () => false,
      );
      if (ready) return;
      await new Promise((done) => setTimeout(done, 200));
    }
  }

  await start();
  return { url, log: () => log, stop, start };
}
