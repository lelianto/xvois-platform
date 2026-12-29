import { isLoopbackUrl, refuseDevelopmentAid } from "@xvois/identity";
import { testAidFromEnv } from "@xvois/onboarding";
import { publicUrlFromEnv } from "./platform";

type Env = Record<string, string | undefined>;
/** Each replaces something that people rely on: their mail box, Google, DNS, or the check of who an assistant is. */
const TEST_AIDS = ["XVOIS_MAIL_DIR", "XVOIS_GOOGLE_ISSUER", "XVOIS_OAUTH_LOCAL_CLIENTS"];

/**
 * Runs once when the server starts. Throws when an aid for tests is set on a real server. Returns one line for every
 * part that is off because of a missing setting, with the names of the settings and never a value.
 */
export function checkStartup(env: Env): string[] {
  const publicUrl = publicUrlFromEnv(env);
  for (const name of TEST_AIDS) if (env[name]?.trim()) refuseDevelopmentAid(name, env, publicUrl);
  testAidFromEnv(env);

  const off: string[] = [];
  const need = (what: string, ...names: string[]) => {
    const missing = names.filter((name) => !env[name]?.trim());
    if (missing.length > 0) off.push(`${what}: set ${missing.join(" and ")}.`);
  };
  const store = env.XVOIS_STORE?.trim() || "memory";
  if (env.K_SERVICE && store !== "firestore") off.push("Accounts, sites and agent access are off: Cloud Run needs XVOIS_STORE=firestore.");
  else if (store === "memory") off.push("Accounts and sites are lost when this server stops: set XVOIS_STORE.");
  need("Sign-in is off", "XVOIS_AUTH_SECRET");
  need("Sign-in with Google is off", "XVOIS_GOOGLE_CLIENT_ID", "XVOIS_GOOGLE_CLIENT_SECRET");
  if (!(isLoopbackUrl(publicUrl) && env.XVOIS_MAIL_DIR?.trim())) {
    need("Codes and messages by email are off", "XVOIS_MAIL_API_URL", "XVOIS_MAIL_API_KEY", "XVOIS_MAIL_FROM");
  }
  need("Published sites cannot sign quotes", "XVOIS_SELLER_MASTER_KEY");
  need("The daily check of sites is off", "XVOIS_JOB_TOKEN");
  need("Nobody can stop a harmful site", "XVOIS_OPERATOR_TOKEN");
  need("Nobody is told about reports", "XVOIS_OPERATOR_EMAIL");
  return off;
}
