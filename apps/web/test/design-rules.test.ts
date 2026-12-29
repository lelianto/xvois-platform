import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** Every file that draws something, so a new page cannot be left out. */
const WEB_FILES = [
  "apps/web/app/globals.css",
  ...["apps/web/app", "apps/web/components"].flatMap((folder) =>
    readdirSync(resolve(process.cwd(), folder), { recursive: true, encoding: "utf8" })
      .map((name) => `${folder}/${name.replaceAll("\\", "/")}`)
      .filter((name) => name.endsWith(".tsx") || (folder.endsWith("components") && name.endsWith(".ts"))),
  ),
].sort();
const BROWSER_FILES = [
  "apps/cli/browser/runtime.html",
  "apps/cli/browser/runtime.js",
  "apps/cli/browser/studio.html",
  "apps/cli/browser/studio.js",
];

async function read(relative: string): Promise<string> {
  return readFile(resolve(process.cwd(), relative), "utf8");
}

describe("web design rules", () => {
  it("uses one typeface, Mona Sans, capped at semibold, and keeps Poppins for the logo name", async () => {
    const layout = await read("apps/web/app/layout.tsx");
    const globals = await read("apps/web/app/globals.css");
    expect(layout).toContain("@fontsource-variable/mona-sans/wght.css");
    expect(layout.match(/@fontsource/g)).toHaveLength(2);
    expect(globals).toContain('--font-sans: "Mona Sans Variable"');
    expect(globals.match(/"Poppins"/g)).toHaveLength(1);
    expect(globals).toMatch(/\.wordmark \{\s*font-family: "Poppins"/);

    for (const file of [...WEB_FILES, ...BROWSER_FILES]) {
      const content = await read(file);
      expect(content, `${file} must not use bold or heavier weights`).not.toMatch(
        /font-(bold|extrabold|black)\b|font-weight:\s*(700|800|900)\b/,
      );
    }
    for (const file of ["apps/cli/browser/runtime.html", "apps/cli/browser/studio.html"]) {
      const html = await read(file);
      expect(html).toContain('"Mona Sans"');
      expect(html).toContain("/fonts/mona-sans-latin-wght-normal.woff2");
      expect(html).not.toMatch(/Poppins|Manrope/);
    }
  });

  it("keeps the command line pages on the same colours as the website", async () => {
    const colours = (css: string) =>
      Object.fromEntries([...css.matchAll(/--([a-z-]+): (#[0-9a-f]{6});/g)].map((match) => [match[1], match[2]]));
    const site = colours(await read("apps/web/app/globals.css"));
    for (const file of ["apps/cli/browser/runtime.html", "apps/cli/browser/studio.html"]) {
      expect(colours(await read(file)), file).toEqual(site);
    }
  });

  it("finds the files by itself", () => {
    for (const file of [
      "app/page.tsx",
      "app/demo/payment/page.tsx",
      "components/demo-checkout.tsx",
      "components/sites/voice-question.tsx",
    ]) {
      expect(WEB_FILES).toContain(`apps/web/${file}`);
    }
  });

  it("gives each page a name, and adds the name of the site in one place", async () => {
    const layout = await read("apps/web/app/layout.tsx");
    expect(layout).toContain('template: "%s | XVOIS"');
    // These two are next to the layout, where the template does not apply.
    const whole = ["apps/web/app/page.tsx", "apps/web/app/not-found.tsx"];
    for (const file of WEB_FILES.filter((name) => name.endsWith("/page.tsx") && !whole.includes(name))) {
      const content = await read(file);
      if (!content.includes("redirect(") || content.includes("title:")) expect(content, `${file} title`).toMatch(/title: ["`]/);
      expect(content, `${file} title`).not.toMatch(/title: (["`]).*XVOIS\1/);
    }
  });

  it("takes sizes, spacing, corners and colours from the scales only", async () => {
    const steps = new Set(["0", "px", "0.5", "1", "2", "3", "4", "6", "8", "12", "16", "24", "auto"]);
    const spacing = /(?<![\w-])-?(?:p[xytrbl]?|m[xytrbl]?|gap(?:-[xy])?|space-[xy])-(\d[\d.]*|px|auto|\[[^\]]+\])(?![\w-])/g;
    for (const file of WEB_FILES.filter((name) => name.endsWith(".tsx"))) {
      const content = await read(file);
      const classes = [...content.matchAll(/"([^"\n]*)"/g)].map((match) => match[1]).join("\n");
      expect(
        [...classes.matchAll(spacing)].filter((match) => !steps.has(match[1] ?? "")).map((match) => match[0]),
        `${file} spacing`,
      ).toEqual([]);
      expect(classes.match(/\b(?:text|rounded|shadow|bg|leading|tracking)-\[/g), `${file} one-off values`).toBeNull();
      expect(
        classes.match(/\btext-(?:xs|sm|base|lg|[2-9]?xl)\b|\brounded-(?:sm|md|lg|[2-4]?xl)\b/g),
        `${file} Tailwind defaults`,
      ).toBeNull();
      expect(classes.match(file.endsWith("site-header.tsx") ? /gradient/g : /gradient|backdrop-blur/g), `${file} decoration`).toBeNull();
      expect(classes.match(/\b(?:duration|delay)-(?:\d|\[)|\bease-(?!out\b)/g), `${file} motion`).toBeNull();
      if (!/ui\/(modal|toast)|page-container/.test(file)) {
        expect(classes.match(/shadow-(?!panel|none)|max-w-(?!measure|bar|app)/g), `${file} shadow or width`).toBeNull();
      }
    }
  });

  it("avoids native browser dropdowns, alerts, and native validation bubbles", async () => {
    for (const file of [...WEB_FILES, ...BROWSER_FILES]) {
      const content = await read(file);
      expect(content, `${file} must not render a native <select>`).not.toMatch(/<select\b/i);
      expect(content, `${file} must not call native alert/confirm/prompt`).not.toMatch(/\b(alert|confirm|prompt)\s*\(/);
    }
    for (const file of ["apps/cli/browser/runtime.html", "apps/cli/browser/studio.html"]) {
      const html = await read(file);
      expect(html).not.toMatch(/type="url"/);
      expect(html).not.toMatch(/\srequired(?=[\s>])/);
    }
    const studioHtml = await read("apps/cli/browser/studio.html");
    expect(studioHtml).toMatch(/<form[^>]*novalidate/i);
    const studioComponent = await read("apps/web/components/xvois-studio.tsx");
    expect(studioComponent).toMatch(/<form[^>]*noValidate/);
    expect(studioComponent).not.toContain('type="url"');
  });

  it("uses custom dropdown and custom toast components instead of native chrome", async () => {
    const runtimeJs = await read("apps/cli/browser/runtime.js");
    expect(runtimeJs).toContain("createCustomSelect");
    expect(runtimeJs).toContain('setAttribute("role", "combobox")');
    expect(runtimeJs).toContain('setAttribute("role", "listbox")');

    const toast = await read("apps/web/components/ui/toast.tsx");
    expect(toast).toContain('role={isError ? "alert" : "status"}');
    const studioComponent = await read("apps/web/components/xvois-studio.tsx");
    expect(studioComponent).toContain("<Toast");
    expect(studioComponent).toContain('tone: "success"');
    expect(studioComponent).toContain('tone: "error"');
  });
});
