import { describe, expect, it } from "vitest";
import type { JsonSchema } from "@xvois/compiler";
import { isSafeRegex, validateArgumentConstraints, validateArguments } from "../src/index.js";

function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1103515245 + 12345) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function randomJson(rng: () => number, depth = 0): unknown {
  const kind = Math.floor(rng() * 7);
  if (depth > 2 || kind === 0) return null;
  if (kind === 1) return rng() < 0.5;
  if (kind === 2) return Math.floor(rng() * 2000) - 1000;
  if (kind === 3) return Number.NaN;
  if (kind === 4) return `s${Math.floor(rng() * 100)}`;
  if (kind === 5) {
    return Array.from({ length: Math.floor(rng() * 4) }, () => randomJson(rng, depth + 1));
  }
  const record: Record<string, unknown> = {};
  for (let index = 0; index < Math.floor(rng() * 4); index += 1) {
    record[`k${index}`] = randomJson(rng, depth + 1);
  }
  return record;
}

function randomSchema(rng: () => number): JsonSchema {
  const types = ["string", "number", "integer", "boolean", "object", "array", "unknown"];
  const type = types[Math.floor(rng() * types.length)] ?? "string";
  const properties: Record<string, JsonSchema> = {};
  const keys = ["k0", "k1", "k2", "topic", "__proto__"];
  for (const key of keys) {
    if (rng() < 0.4) {
      properties[key] = {
        type: types[Math.floor(rng() * types.length)],
        ...(rng() < 0.3 ? { minLength: Math.floor(rng() * 5), maxLength: Math.floor(rng() * 20) } : {}),
        ...(rng() < 0.3 ? { minimum: Math.floor(rng() * 10), maximum: Math.floor(rng() * 20) } : {}),
        ...(rng() < 0.3 ? { pattern: "(a+)+$" } : {}),
        ...(rng() < 0.3 ? { enum: ["a", 1, true] } : {}),
      };
    }
  }
  return {
    type,
    properties,
    required: keys.filter(() => rng() < 0.2),
    additionalProperties: rng() < 0.5,
    items: { type: "string" },
  };
}

describe("fuzz: argument and schema validation", () => {
  it("never throws for randomized schemas and arguments", () => {
    const rng = createRng(0x1234abcd);
    for (let iteration = 0; iteration < 500; iteration += 1) {
      const schema = randomSchema(rng);
      const args = randomJson(rng);
      expect(() => validateArguments(schema, args)).not.toThrow();
      const result = validateArguments(schema, args);
      expect(typeof result.ok).toBe("boolean");
      expect(Array.isArray(result.issues)).toBe(true);
      expect(result.issues.every((issue) => typeof issue === "string")).toBe(true);
    }
  });

  it("keeps constraint checks and regex safety guards total on hostile input", () => {
    const rng = createRng(0xaa55aa55);
    const alphabet = "()*+{}[]\\.a|^$?-";
    for (let iteration = 0; iteration < 500; iteration += 1) {
      const type = rng() < 0.5 ? "string" : "number";
      const value = type === "string" ? `v${Math.floor(rng() * 50)}` : rng() * 200 - 100;
      const schema: JsonSchema = {
        type,
        pattern: Array.from({ length: Math.floor(rng() * 60) }, () => alphabet[Math.floor(rng() * alphabet.length)] ?? "").join(""),
        minLength: Math.floor(rng() * 5),
        maxLength: Math.floor(rng() * 10),
        minimum: rng() * 10,
        maximum: rng() * 100,
        exclusiveMinimum: rng() * 5,
        exclusiveMaximum: rng() * 200,
      };
      const issues: string[] = [];
      expect(() => validateArgumentConstraints(schema, "k0", value, issues)).not.toThrow();
      expect(issues.every((issue) => typeof issue === "string")).toBe(true);
      expect(() => isSafeRegex(String(schema.pattern))).not.toThrow();
      expect(isSafeRegex("a".repeat(500))).toBe(false);
    }
  });
});
