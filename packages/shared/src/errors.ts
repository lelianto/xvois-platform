export type XvoisErrorCode =
  | "INVALID_URL"
  | "BLOCKED_URL"
  | "BLOCKED_BY_ROBOTS"
  | "BLOCKED_BY_WEBSITE"
  | "FETCH_FAILED"
  | "TOO_MANY_REDIRECTS"
  | "RESPONSE_TOO_LARGE"
  | "UNSUPPORTED_CONTENT_TYPE"
  | "FETCH_TIMEOUT"
  | "VALIDATION_FAILED"
  | "NOT_PUBLISHABLE"
  | "ACTION_DENIED"
  | "CAPABILITY_NOT_FOUND"
  | "UNSUPPORTED_CAPABILITY"
  | "INVALID_ARGUMENTS"
  | "PAGE_LOAD_FAILED"
  | "OUTCOME_UNVERIFIED"
  | "AI_BUDGET_EXCEEDED"
  | "AI_DISABLED"
  | "AI_PROVIDER_ERROR"
  | "BUDGET_LOCK_TIMEOUT"
  | "RATE_LIMITED"
  | "REQUEST_CANCELLED"
  | "DOMAIN_VERIFICATION_FAILED"
  | "OWNER_APPROVAL_INVALID"
  | "REGISTRY_VERSION_CONFLICT"
  | "REGISTRY_NOT_FOUND"
  | "REGISTRY_INVALID"
  | "A2A_ERROR"
  | "UNAUTHENTICATED"
  | "STEP_UP_REQUIRED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "ACTION_FAILED"
  | "CONSENT_INVALID"
  | "CONSENT_EXPIRED"
  | "OFFER_INVALID"
  | "OFFER_STALE"
  | "OFFER_DUPLICATE_ID"
  | "QUOTE_INVALID"
  | "QUOTE_EXPIRED"
  | "QUOTE_NOT_FIRM"
  | "QUOTE_SIGNATURE_INVALID"
  | "QUOTE_OFFER_MISMATCH"
  | "QUOTE_TOTAL_MISMATCH"
  | "QUOTE_REQUEST_INVALID"
  | "QUOTE_OFFER_NOT_QUOTABLE"
  | "ORDER_INVALID_STATE"
  | "ORDER_EXPIRED"
  | "IDEMPOTENCY_CONFLICT"
  | "MANDATE_INVALID"
  | "MANDATE_EXCEEDED"
  | "SPENDING_LIMIT_EXCEEDED"
  | "STORE_CONFLICT"
  | "CONFIG_ERROR";

/** Typed error used across XVOIS packages. Carries a stable code and safe details. */
export class XvoisError extends Error {
  readonly code: XvoisErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: XvoisErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "XvoisError";
    this.code = code;
    this.details = details;
  }
}
