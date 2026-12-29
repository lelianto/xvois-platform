import { XvoisError } from "./errors.js";

interface NodeBuiltins {
  "node:dns/promises": typeof import("node:dns/promises");
  "node:fs": typeof import("node:fs");
  "node:http": typeof import("node:http");
  "node:https": typeof import("node:https");
  "node:net": typeof import("node:net");
  "node:path": typeof import("node:path");
  "node:sqlite": typeof import("node:sqlite");
  "node:url": typeof import("node:url");
}

/**
 * Loads a Node module when it is first needed. The package index is also imported by code that never touches the
 * network, such as browser bundles, and a bundler fails on any `import` of `node:*`, static or dynamic.
 */
export function nodeBuiltin<Id extends keyof NodeBuiltins>(id: Id): NodeBuiltins[Id] {
  const loaded = typeof process === "undefined" ? undefined : (process.getBuiltinModule?.(id) as NodeBuiltins[Id] | undefined);
  if (!loaded) throw new XvoisError("CONFIG_ERROR", `${id} is not available in this environment. Node 22.13 or newer is required.`);
  return loaded;
}
