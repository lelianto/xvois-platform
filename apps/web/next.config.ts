import type { NextConfig } from "next";
import { SECURITY_HEADERS } from "./lib/security-headers";

const m1Headers = [
  { key: "Access-Control-Allow-Origin", value: "*" },
  { key: "Access-Control-Allow-Methods", value: "GET, OPTIONS" },
  { key: "Access-Control-Allow-Headers", value: "*" },
  { key: "Cache-Control", value: "no-store" },
];

const m1Paths = [
  "/agent-manifest.json",
  "/links.json",
  "/offers.json",
  "/xvois_com.network.json",
  "/.well-known/xvois-offers.json",
  "/.well-known/jwks.json",
];

/** Leads programs from a page to the files that are made for them. */
const discoveryLinks = [
  '</.well-known/api-catalog>; rel="api-catalog"',
  '</.well-known/ai-catalog.json>; rel="ai-catalog"; type="application/ai-catalog+json"',
  '</openapi.json>; rel="service-desc"; type="application/json"',
  '</developers>; rel="service-doc"; type="text/html"',
  '</llms.txt>; rel="describedby"; type="text/plain"',
].join(", ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Workspace packages ship TypeScript source with ".js" import specifiers.
  transpilePackages: [
    "ai",
    "commerce",
    "compiler",
    "identity",
    "onboarding",
    "protocol-adapters",
    "runtime",
    "shared",
    "store",
    "trust",
  ].map((name) => `@xvois/${name}`),
  serverExternalPackages: ["@google-cloud/firestore", "playwright-core"],
  webpack(config) {
    config.resolve.extensionAlias = { ...config.resolve.extensionAlias, ".js": [".ts", ".tsx", ".js"] };
    return config;
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS.filter(({ key }) => key !== "X-Frame-Options") },
      {
        source: "/:path((?!bridge/action-bridge\\.html$).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=()" },
        ],
      },
      ...["/", "/developers"].map((source) => ({ source, headers: [{ key: "Link", value: discoveryLinks }] })),
      ...m1Paths.map((source) => ({ source, headers: m1Headers })),
      { source: "/.well-known/jwks.json", headers: [{ key: "Content-Type", value: "application/jwk-set+json" }] },
    ];
  },
};

export default nextConfig;
