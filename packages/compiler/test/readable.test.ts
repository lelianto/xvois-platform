import { describe, expect, it } from "vitest";
import { readableText } from "../src/index.js";

describe("readableText", () => {
  it("keeps each block on its own line and leaves out what a visitor does not read", () => {
    const html = `<body><nav>Menu</nav><h1>Rooms</h1><p>From <b>80</b> USD.</p><script>x()</script><div hidden>Secret</div></body>`;
    expect(readableText(html)).toBe("# Rooms\nFrom 80 USD.");
  });

  it("ends a heading with its card, so later text is not read as part of it", () => {
    const html = `<body><article><h3>Pro</h3><p>19 dollars</p></article><p>Taxes may apply.</p><footer>Contact us</footer></body>`;
    expect(readableText(html)).toBe("# Pro\n19 dollars\n#\nTaxes may apply.\n#\nContact us");
  });

  it("reads content that React streams in hidden blocks", () => {
    expect(readableText(`<body><p>Loading</p><div hidden id="S:0"><p>Real text</p></div></body>`)).toBe("Loading\nReal text");
  });
});
