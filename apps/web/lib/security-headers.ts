import manifest from "../public/agent-manifest.json";
import { allowedPeersOf } from "./agent/partner";
import { MODEL_ORIGINS } from "./agent/providers";

/** Where every page may send requests: this site, the model providers and the partners in the public manifest. */
const CONNECT_SOURCES = ["'self'", ...MODEL_ORIGINS, ...allowedPeersOf(manifest)];

export function contentSecurityPolicy(options: {
  nonce: string;
  development: boolean;
  /** The one seller whose public key this page reads, as a checked host name. */
  seller?: string;
  /** Validated pilot domains whose public keys the comparison page reads. */
  sellers?: readonly string[];
}): string {
  const { nonce, development, seller, sellers = [] } = options;
  const connect = new Set([...CONNECT_SOURCES, ...(seller ? [`https://${seller}`] : []), ...sellers.map((host) => `https://${host}`)]);
  return [
    "default-src 'none'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${[...connect].join(" ")}${development ? " ws:" : ""}`,
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export const SECURITY_HEADERS = [
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
];
