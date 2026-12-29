// Serves the hotel fixture site on 127.0.0.1:8080 for local CLI tests.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 8080);
const html = readFileSync("fixtures/hotel/index.html");

createServer((_request, response) => {
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(html);
}).listen(port, "127.0.0.1", () => {
  console.log(`Hotel fixture: http://127.0.0.1:${port}/`);
});
