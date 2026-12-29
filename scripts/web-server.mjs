// Runs apps/web like `next start` or `next dev`, and also takes the WebSockets of spoken conversations, because
// Next.js routes cannot. The conversation itself is in apps/web/lib/server/vois-live.ts.
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "../apps/web");
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { hostname: { type: "string", short: "H" }, port: { type: "string", short: "p" }, webpack: { type: "boolean" } },
});
const dev = positionals[0] === "dev";
// Next.js reads this while it loads.
process.env.NODE_ENV ||= dev ? "development" : "production";
const port = Number(values.port ?? process.env.PORT ?? 3000);

const require = createRequire(resolve(dir, "package.json"));
const next = require("next");
const { WebSocketServer } = require("ws");

const server = createServer();
const app = next({ dev, dir, port, hostname: values.hostname ?? "localhost", httpServer: server, ...(dev ? { webpack: true } : {}) });
await app.prepare();
const handle = app.getRequestHandler();
const upgrade = app.getUpgradeHandler();
const sockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });

server.on("request", (request, response) => void handle(request, response));
server.on("upgrade", (request, socket, head) => {
  if (request.url?.split("?")[0] !== "/api/vois/live") {
    if (dev) void upgrade(request, socket, head);
    else socket.destroy();
    return;
  }
  socket.on("error", () => socket.destroy());
  // apps/web/instrumentation.ts puts it there when voice is on.
  const live = globalThis[Symbol.for("xvois.vois-live")];
  const refusal = !live ? "404 Not Found" : !live.allows(request.headers) ? "403 Forbidden" : undefined;
  if (refusal) {
    socket.end(`HTTP/1.1 ${refusal}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    return;
  }
  sockets.handleUpgrade(request, socket, head, (client) => live.open(client, request.headers));
});

server.listen(port, values.hostname, () => console.log(`Ready on http://${values.hostname ?? "localhost"}:${port}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    for (const client of sockets.clients) client.close(1001);
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    // Cloud Run waits ten seconds.
    setTimeout(() => process.exit(0), 8_000).unref();
  });
}
