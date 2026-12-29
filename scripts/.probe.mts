import { extractOffers } from "../packages/compiler/src/index.js";
const now = "2026-12-28T00:00:00.000Z";
const run = (name: string, body: string) => { const t = performance.now(); const r = extractOffers([{ url: "https://a.example/pricing", html: `<html><body><main>${body}</main></body></html>` }] as never, { now } as never); console.log(name, Math.round(performance.now() - t), "ms", (r as any).offers?.length); };
for (const n of [250, 500, 1000]) {
  run(`boxes ${n}`, Array.from({ length: n }, (_, i) => `<div><div><p>Plan ${i}</p><p>$${i + 1}</p><p>/month</p></div></div>`).join(""));
  run(`nested ${n}`, "<div>".repeat(n) + "<p>Plan</p><p>$5</p>" + "</div>".repeat(n));
  run(`flat ${n}`, Array.from({ length: n }, (_, i) => `<span>$${i + 1}</span>`).join(""));
}
