import type { JsonSchema } from "@xvois/compiler";
import { validateArgumentConstraints } from "@xvois/trust";

export interface QueryArgumentResult {
  ok: boolean;
  args: Record<string, unknown>;
  issues: string[];
}

function propertyType(schema: JsonSchema): string {
  return typeof schema.type === "string" ? schema.type : "string";
}

/**
 * Normalizes query arguments for one api_read capability. Only properties declared in the
 * capability input schema are accepted. Values that arrive as query-string text are coerced
 * to the declared number, integer, or boolean type.
 */
export function normalizeApiQueryArguments(schema: JsonSchema, raw: unknown): QueryArgumentResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, args: {}, issues: ["Arguments must be an object."] };
  }
  const record = raw as Record<string, unknown>;
  const properties = schema.properties ?? {};
  const issues: string[] = [];
  const args: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(record)) {
    if (!(key in properties)) {
      issues.push(`Unknown argument: ${key}`);
      continue;
    }
    if (value === undefined) continue;
    const property = properties[key]!;
    const type = propertyType(property);
    if (type === "string") {
      if (typeof value !== "string") issues.push(`Argument ${key} must be a string.`);
      else args[key] = value;
    } else if (type === "number" || type === "integer") {
      const numberValue = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
      if (!Number.isFinite(numberValue) || (type === "integer" && !Number.isInteger(numberValue))) {
        issues.push(`Argument ${key} must be ${type === "integer" ? "an integer." : "a number."}`);
      } else {
        args[key] = numberValue;
      }
    } else if (type === "boolean") {
      if (typeof value === "boolean") args[key] = value;
      else if (value === "true" || value === "false") args[key] = value === "true";
      else issues.push(`Argument ${key} must be a boolean.`);
    } else {
      issues.push(`Argument ${key} has an unsupported query type.`);
    }
  }

  for (const required of schema.required ?? []) {
    if (!(required in args)) issues.push(`Missing required argument: ${required}`);
  }
  for (const [key, property] of Object.entries(properties)) {
    if (!(key in args)) continue;
    if (Array.isArray(property.enum) && !property.enum.includes(args[key])) {
      issues.push(`Argument ${key} must be one of: ${property.enum.join(", ")}`);
    }
    validateArgumentConstraints(property, key, args[key], issues);
  }

  return { ok: issues.length === 0, args, issues };
}

/** Appends validated api_read arguments as query parameters on the capability URL. */
export function buildApiReadUrl(baseUrl: string, schema: JsonSchema, args: unknown): string {
  const url = new URL(baseUrl);
  if (typeof args !== "object" || args === null || Array.isArray(args)) return url.toString();
  const properties = schema.properties ?? {};
  const record = args as Record<string, unknown>;
  for (const [key, value] of Object.entries(record)) {
    if (!(key in properties)) continue;
    if (value === undefined || value === null) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}
