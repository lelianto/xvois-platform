// Shows which websites the search engines find for needs written in Indonesian. It uses every engine with a key in .env:
// TAVILY_API_KEY (one credit for each need) and PARALLEL_API_KEY (both modes, about 0.006 dollars for each need).
//   npx tsx --env-file=.env scripts/try-web-search.mts [number of needs]
import { createParallelEngine, createTavilyEngine, createWebSearch, type WebSearchEngine } from "../apps/web/lib/server/web-search.js";
import { MemoryStore } from "../packages/store/src/index.js";

const NEEDS = [
  "layanan kirim email massal 50 ribu per bulan",
  "aplikasi pantau website mati dengan notifikasi WhatsApp",
  "hosting murah untuk toko online",
  "aplikasi kasir untuk warung makan",
  "software akuntansi untuk UMKM",
  "aplikasi absensi karyawan online",
  "jasa pembuatan website perusahaan",
  "sewa mobil dengan sopir di Yogyakarta",
  "katering harian kantor di Jakarta Selatan",
  "hotel keluarga di Bandung di bawah 700 ribu",
  "kursus bahasa Inggris online untuk pekerja",
  "cetak kemasan kotak makanan jumlah kecil",
  "sepatu lari lokal di bawah 500 ribu",
  "jasa bersih rumah harian di Surabaya",
  "supplier kopi biji sangrai untuk kafe",
  "software HRD dan payroll Indonesia",
  "WhatsApp API resmi untuk bisnis",
  "jasa pindahan rumah antar kota",
  "paket internet kantor kecil",
  "payment gateway biaya rendah untuk QRIS",
];
const { TAVILY_API_KEY: tavily, PARALLEL_API_KEY: parallel } = process.env;
const engines: Array<[string, WebSearchEngine]> = [
  ...(tavily ? [["tavily", createTavilyEngine({ apiKey: tavily })] as [string, WebSearchEngine]] : []),
  ...(parallel
    ? (["fast", "basic"] as const).map((mode): [string, WebSearchEngine] => [`parallel ${mode}`, createParallelEngine({ apiKey: parallel, mode })])
    : []),
];
if (engines.length === 0) {
  console.error("Set TAVILY_API_KEY or PARALLEL_API_KEY in .env first.");
  process.exit(1);
}
const wanted = Number(process.argv[2] ?? NEEDS.length);
if (!Number.isInteger(wanted) || wanted < 1) {
  console.error("The number of needs must be 1 or more.");
  process.exit(1);
}

const totals = new Map(engines.map(([name]) => [name, { found: 0, failed: 0, ms: 0 }]));
const needs = NEEDS.slice(0, wanted);
for (const need of needs) {
  // All engines at once, so all needs take well under a minute.
  const lines = await Promise.all(
    engines.map(async ([name, engine]) => {
      const total = totals.get(name)!;
      const start = performance.now();
      try {
        // The same way as for a buyer, with its order and filter, but without the count of the day.
        const find = createWebSearch({ engines: [{ engine, dailyMax: 1 }], store: new MemoryStore(), onError: (error) => console.error(String(error)) });
        const hosts = (await find(need)).pages.map(({ host }) => host);
        total.found += hosts.length;
        return `  ${name.padEnd(14)} ${hosts.slice(0, 6).join(", ") || "nothing"}`;
      } catch (error) {
        total.failed += 1;
        return `  ${name.padEnd(14)} failed: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        total.ms += performance.now() - start;
      }
    }),
  );
  console.log(`\n${need}\n${lines.join("\n")}`);
}

console.log("");
for (const [name, { found, failed, ms }] of totals) {
  const each = needs.length;
  console.log(`${name.padEnd(14)} ${(found / each).toFixed(1)} websites per need, ${Math.round(ms / each)} ms, ${failed} failed`);
}
console.log("Judge by hand: how many of the websites really sell what was asked for?");
if ([...totals.values()].some(({ failed }) => failed > 0)) process.exitCode = 1;
