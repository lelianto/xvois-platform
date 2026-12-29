import { describe, expect, it } from "vitest";
import { extractPage } from "../src/index.js";
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

describe("fuzz: HTML extraction", () => {
  it("never throws on malformed or adversarial HTML-like documents", () => {
    const rng = createRng(0xdecafbad);
    const pieces = [
      "<html>",
      "</html>",
      "<head>",
      "<title>",
      "</title>",
      "<body>",
      "<h1>",
      "</h1>",
      "<script>",
      "</script>",
      '<form action="/x" method="post">',
      '<input name="password" type="password">',
      '<input name="name">',
      "</form>",
      '<a href="javascript:alert(1)">x</a>',
      '<a href="https://tours.example/a">link</a>',
      '<link rel="service-desc" href="https://tours.example/openapi.json">',
      '<script type="application/ld+json">{"@type":"Organization"}</script>',
      "<!-- comment",
      "<!-->",
      "<!DOCTYPE html>",
      "&amp;&lt;&#x41;&#999999999;",
      "\u0000\uffff\ud83d\ude00",
      "plain text",
      '"',
      "'",
      ">",
      "<",
    ];
    for (let iteration = 0; iteration < 300; iteration += 1) {
      const count = 1 + Math.floor(rng() * 40);
      let html = "";
      for (let index = 0; index < count; index += 1) {
        html += pieces[Math.floor(rng() * pieces.length)] ?? "";
      }
      const page = extractPage(html, "https://tours.example/");
      expect(page.url).toBe("https://tours.example/");
      expect(typeof page.title).toBe("string");
      expect(typeof page.text).toBe("string");
      expect(Array.isArray(page.forms)).toBe(true);
      expect(Array.isArray(page.links)).toBe(true);
      expect(page.text.length).toBeLessThan(100_000);
    }
  });
});
