import { XvoisError } from "@xvois/shared";

type Env = Record<string, string | undefined>;
const REPORTED = "type.googleapis.com/google.devtools.clouderrorreporting.v1beta1.ReportedErrorEvent";

/**
 * On Cloud Run one line of JSON, which Cloud Logging and Error Reporting understand. Of the details of an error only
 * `problem`, `reason` and `cause` are written, because others can hold what a person typed.
 */
export function logError(what: string, error?: unknown, env: Env = process.env): void {
  const details = error instanceof XvoisError ? error.details : {};
  const text = (name: string) => (typeof details[name] === "string" ? { [name]: details[name].slice(0, 500) } : {});
  const facts = {
    ...(error instanceof XvoisError ? { code: error.code } : {}),
    ...text("problem"),
    ...text("reason"),
    ...text("cause"),
  };
  const trace = error instanceof Error ? (error.stack ?? `${error.name}: ${error.message}`) : error === undefined ? "" : String(error);
  const message = trace ? `${what}: ${trace}` : what;
  if (env.K_SERVICE) {
    console.error(JSON.stringify({ severity: "ERROR", message, ...(error instanceof Error ? { "@type": REPORTED } : {}), ...facts }));
  } else console.error(message, facts);
}

export function logInfo(message: string, env: Env = process.env, fields: Record<string, string | number | boolean> = {}): void {
  if (env.K_SERVICE) console.log(JSON.stringify({ ...fields, severity: "INFO", message }));
  else console.log(message, fields);
}
