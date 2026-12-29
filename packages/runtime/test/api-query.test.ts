import { describe, expect, it } from "vitest";
import { normalizeApiQueryArguments } from "../src/index.js";

const SCHEMA = {
  type: "object",
  properties: {
    limit: { type: "integer", minimum: 1, maximum: 50 },
    query: { type: "string", minLength: 2, maxLength: 5, pattern: "^[a-z]+$" },
  },
  required: [],
  additionalProperties: false,
};

describe("normalizeApiQueryArguments constraints", () => {
  it("accepts values inside OpenAPI constraints", () => {
    expect(normalizeApiQueryArguments(SCHEMA, { limit: 2, query: "abc" }).ok).toBe(true);
  });

  it("rejects numeric values outside minimum and maximum", () => {
    expect(normalizeApiQueryArguments(SCHEMA, { limit: 0 }).ok).toBe(false);
    expect(normalizeApiQueryArguments(SCHEMA, { limit: 51 }).ok).toBe(false);
  });

  it("rejects strings outside length and pattern constraints", () => {
    expect(normalizeApiQueryArguments(SCHEMA, { query: "a" }).ok).toBe(false);
    expect(normalizeApiQueryArguments(SCHEMA, { query: "abcdef" }).ok).toBe(false);
    expect(normalizeApiQueryArguments(SCHEMA, { query: "ABC" }).ok).toBe(false);
  });
});
