function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const item = (value as Record<string, unknown>)[key];
      if (item !== undefined) sorted[key] = canonicalize(item);
    }
    return sorted;
  }
  return value;
}

/** Deterministic JSON used by every signature and hash. No Node imports, so browsers can load it. */
export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}
