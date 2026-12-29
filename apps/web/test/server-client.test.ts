import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";

/** Next.js builds a server file that calls a function of a "use client" file, and then every request to it fails. */
it("server files take only components from browser files", async () => {
  const root = join(process.cwd(), "apps/web");
  const names = (
    await Promise.all(
      ["app", "components"].map(async (dir) => (await readdir(join(root, dir), { recursive: true })).map((name) => join(dir, name))),
    )
  )
    .flat()
    .filter((name) => /\.tsx?$/.test(name));
  const files = new Map(
    await Promise.all(names.map(async (name) => [name.replaceAll("\\", "/"), await readFile(join(root, name), "utf8")] as const)),
  );
  const isClient = (source: string | undefined) => source !== undefined && /^\s*"use client"/.test(source);
  const wrong: string[] = [];
  for (const [name, source] of files) {
    if (isClient(source)) continue;
    for (const [, list = "", path = ""] of source.matchAll(/import \{([^}]*)\} from "@\/(components\/[^"]+)"/g)) {
      if (!isClient(files.get(`${path}.tsx`) ?? files.get(`${path}.ts`))) continue;
      const values = list.split(",").map((item) => item.trim());
      wrong.push(...values.filter((item) => /^[a-z]/.test(item) && !item.startsWith("type ")).map((item) => `${name}: ${item}`));
    }
  }
  expect(wrong).toEqual([]);
});
