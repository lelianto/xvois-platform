const SECRET_VALUE_PATTERNS: RegExp[] = [
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bsk-[0-9A-Za-z_-]{16,}\b/g,
  /\bsk_(?:live|test)_[0-9A-Za-z]{16,}\b/g,
  /\bsmq_(?:live|test)_[0-9A-Za-z_-]{8,}\b/g,
  /\bgh[pousr]_[0-9A-Za-z]{20,}\b/g,
  /\bgithub_pat_[0-9A-Za-z_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\beyJ[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\.[0-9A-Za-z_-]{10,}\b/g,
  /\bBearer\s+[0-9A-Za-z._~+/-]{10,}=*/gi,
];

export const REDACTED = "[REDACTED]";

/** Removes known secret shapes from free text before it reaches logs or reports. */
export function redactText(input: string): string {
  let output = input;
  for (const pattern of SECRET_VALUE_PATTERNS) {
    output = output.replace(pattern, REDACTED);
  }
  return output;
}

/** Returns true when text contains a known secret shape. The value is never returned. */
export function containsSecret(input: string): boolean {
  return SECRET_VALUE_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    const matched = pattern.test(input);
    pattern.lastIndex = 0;
    return matched;
  });
}

const SECRET_KEY_PATTERN = /(api[-_]?key|secret|token|password|passwd|authorization|cookie|credential|otp|cvv|card)/i;

/** Deep-copies a value and replaces values stored under secret-looking keys. */
export function redactSecrets<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item)) as T;
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = SECRET_KEY_PATTERN.test(key) ? REDACTED : redactSecrets(item);
    }
    return result as T;
  }
  return value;
}
