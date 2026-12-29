/** Calls the routes that belong to the pages. Every failure is an `ApiError` with a message for people. */

export class ApiError extends Error {
  constructor(
    /** The code of the server, or `NETWORK` when there was no answer and `BAD_ANSWER` when it could not be read. */
    readonly code: string,
    message: string,
    readonly status = 0,
    readonly problem?: string,
    /** Seconds until another try makes sense. */
    readonly wait?: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const UNREADABLE = "Something went wrong. Try again later.";

export async function api<T>(path: string, options: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: object } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? "GET",
      cache: "no-store",
      ...(options.body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(options.body) } : {}),
    });
  } catch {
    throw new ApiError("NETWORK", "XVOIS could not be reached. Check your connection and try again.");
  }
  const data = await response.json().catch(() => undefined);
  if (response.ok && data !== undefined) return data as T;
  const error = data?.error;
  if (typeof error?.code !== "string" || typeof error.message !== "string") throw new ApiError("BAD_ANSWER", UNREADABLE, response.status);
  const wait = Number(response.headers.get("Retry-After")) || undefined;
  throw new ApiError(error.code, error.message, response.status, error.problem, wait);
}

/** Works with the error of any client file, because it reads only the code. */
function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export const isSignedOut = (error: unknown) => hasCode(error, "UNAUTHENTICATED");
export const needsStepUp = (error: unknown) => hasCode(error, "STEP_UP_REQUIRED");

export function errorText(error: unknown): string {
  return error instanceof ApiError ? error.message : UNREADABLE;
}
