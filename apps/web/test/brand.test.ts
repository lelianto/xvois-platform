import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cn } from "../lib/utils";
import { ACCOUNT_NAV, FOOTER_NAV, HEADER_NAV, isCurrentPath, MEMBER_NAV, SIGN_IN_NAV, START_NAV, visibleNav } from "../lib/site-nav.js";

const web = (path: string) => resolve(process.cwd(), "apps/web", path);
const read = (path: string) => readFile(web(path), "utf8");

async function pngSize(path: string): Promise<{ width: number; height: number; alpha: boolean }> {
  const bytes = await readFile(web(path));
  expect(bytes.subarray(1, 4).toString("ascii")).toBe("PNG");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: bytes[25] === 6 };
}

async function webpSize(path: string): Promise<{ width: number; height: number; alpha: boolean }> {
  const bytes = await readFile(web(path));
  expect(bytes.subarray(8, 16).toString("ascii")).toBe("WEBPVP8X");
  return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1, alpha: (bytes[20]! & 0x10) !== 0 };
}

function luminance(hex: string): number {
  const channel = (start: number) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

describe("site navigation", () => {
  const footer = FOOTER_NAV.flatMap(({ items }) => items);

  it("lists every destination once in the bar and once in the footer", () => {
    for (const all of [[...HEADER_NAV, START_NAV, SIGN_IN_NAV, MEMBER_NAV, ACCOUNT_NAV], footer]) {
      expect(new Set(all.map((item) => item.href)).size).toBe(all.length);
      expect(new Set(all.map((item) => item.label)).size).toBe(all.length);
    }
  });

  it("uses one name for one destination everywhere", () => {
    const names = new Map<string, string>();
    for (const { href, label } of [...HEADER_NAV, START_NAV, SIGN_IN_NAV, MEMBER_NAV, ACCOUNT_NAV, ...footer]) {
      expect(names.get(href) ?? label, href).toBe(label);
      names.set(href, label);
    }
  });

  it("opens quote pages and files as a new document", () => {
    for (const { href, fullLoad } of [...HEADER_NAV, ...footer]) {
      if (/^\/(quote-desk|agents|agent-manifest)/.test(href)) expect(fullLoad, href).toBe(true);
    }
  });

  it("drops hidden pages, so a page that is switched off is never linked", () => {
    const hrefs = visibleNav([...HEADER_NAV, ...footer], ["/provider", "/actions"]).map((item) => item.href);
    expect(hrefs).toContain("/quote-desk");
    expect(hrefs).not.toContain("/provider");
    expect(hrefs).not.toContain("/actions");
  });

  it("marks only the page that is open", () => {
    expect(isCurrentPath("/quote-desk", "/quote-desk")).toBe(true);
    expect(isCurrentPath("/quote-desk/order", "/quote-desk")).toBe(true);
    expect(isCurrentPath("/quote-desk-old", "/quote-desk")).toBe(false);
    expect(isCurrentPath(null, "/quote-desk")).toBe(false);
  });
});

describe("shared page frame", () => {
  it("comes from the layout, so no page draws its own site header or footer", async () => {
    const layout = await read("app/layout.tsx");
    expect(layout).toContain("<SiteHeader");
    expect(layout).toContain("<SiteFooter");
    const pages = (await readdir(web("components"))).filter((name) => name.endsWith(".tsx") && !name.startsWith("site-"));
    for (const name of pages) {
      const source = await read(`components/${name}`);
      expect(source, `${name} must not link back home by itself`).not.toContain("Back to home");
      expect(source, `${name} must not call the live site a local workspace`).not.toContain("Local workspace");
      expect(source, `${name} must not draw its own logo header`).not.toMatch(/<header className="border-b border-line bg-surface">/);
    }
  });

  it("shows a missing page in the same style, with a way back", async () => {
    const missing = await read("app/not-found.tsx");
    expect(missing).toContain("<Page title=");
    expect(missing).toContain('href="/"');
  });

  it("keeps the header in view and the page still when the scrollbar comes and goes", async () => {
    expect(await read("components/site-header.tsx")).toMatch(/<header className="[^"]*\bsticky top-0\b/);
    expect(await read("app/globals.css")).toContain("scrollbar-gutter: stable;");
    expect(cn("max-w-page px-4", "max-w-bar")).toBe("px-4 max-w-bar");
  });

  it("lines the header, the pages and the footer up in one container", async () => {
    for (const name of ["site-header", "site-footer", "home"])
      expect(await read(`components/${name}.tsx`), name).toContain("<PageContainer");
    // The frames draw the title, so no page has its own <h1> except the home page.
    const frames = ["page-container.tsx", "app-shell.tsx", "home.tsx"];
    const files = (await readdir(web("components"), { recursive: true })).map((name) => name.replaceAll("\\", "/"));
    for (const name of files.filter((file) => file.endsWith(".tsx"))) {
      const source = await read(`components/${name}`);
      expect(/<h1\b/.test(source), `${name} title`).toBe(frames.includes(name));
      expect(/<main\b/.test(source), `${name} main`).toBe(frames.includes(name));
    }
    for (const name of frames) expect(await read(`components/${name}`), name).toContain('<main id="main"');
    expect(await read("app/layout.tsx")).toContain('href="#main"');
  });

  it("keeps text and controls readable on the page backgrounds", async () => {
    const css = await read("app/globals.css");
    const value = (name: string) => css.match(new RegExp(`--${name}: (#[0-9a-f]{6});`))?.[1] ?? "";
    for (const text of ["ink", "muted", "teal", "teal-ink", "copper", "danger"]) {
      for (const background of ["surface", "canvas", "stage"]) {
        expect(contrast(value(text), value(background)), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const status of ["copper", "danger"]) {
      expect(contrast(value(status), value(`${status}-tint`)), `${status} on its tint`).toBeGreaterThanOrEqual(4.5);
    }
    expect(contrast(value("teal-ink"), value("teal-tint"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(value("line-strong"), value("surface")), "field outline").toBeGreaterThanOrEqual(3);
  });
});

describe("logo files", () => {
  it("ships the symbol at a 3:2 ratio with transparency", async () => {
    for (const path of ["public/brand/xvois-symbol.webp", "public/brand/xvois-symbol-small.webp"]) {
      const { width, height, alpha } = await webpSize(path);
      expect(width / height).toBe(1.5);
      expect(alpha).toBe(true);
    }
  });

  it("ships the icons and sharing image at the sizes browsers and social sites expect", async () => {
    expect(await pngSize("app/icon.png")).toMatchObject({ width: 192, height: 192, alpha: true });
    expect(await pngSize("app/apple-icon.png")).toMatchObject({ width: 180, height: 180, alpha: false });
    expect(await pngSize("app/opengraph-image.png")).toMatchObject({ width: 1200, height: 630 });
    expect((await read("app/opengraph-image.alt.txt")).trim()).not.toBe("");
    const ico = await readFile(web("app/favicon.ico"));
    const sizes = Array.from({ length: ico.readUInt16LE(4) }, (_, index) => ico[6 + index * 16]);
    expect(sizes).toEqual([16, 32, 48]);
  });

  it("gives the logo a text name and a fixed size", async () => {
    const mark = await read("components/xvois-mark.tsx");
    expect(mark).toMatch(/width=\{/);
    expect(mark).toMatch(/height=\{/);
    expect(mark).toContain("alt=");
    expect(mark).not.toContain("<svg");
  });
});
