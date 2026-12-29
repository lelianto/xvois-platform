import type { RateLimitOptions } from "./http.js";

export interface ParsedArgs {
  command: string;
  subcommand?: string;
  positionals: string[];
  out: string;
  maxPages: number;
  maxDepth: number;
  port: number;
  host?: string;
  allowedOrigins: string[];
  authToken?: string;
  dataDir: string;
  argsJson: string;
  grants: string[];
  approve: boolean;
  model?: string;
  apiOperationId?: string;
  offerTtlSeconds?: number;
  maxOffers?: number;
  json: boolean;
  allowLoopback: boolean;
  rateLimit?: RateLimitOptions | false;
  owner?: string;
  domainRecord?: string;
  approvalOut?: string;
  registryDir?: string;
  bundleVersion?: string;
  domainToken?: string;
  domainMethod?: "well-known" | "dns-txt";
  domainOut?: string;
  requiresApproval?: boolean;
  /** Days an owner approval of an offer stays valid. */
  validDays?: number;
  /** approve-agent also approves every fixed price. */
  includePrices?: boolean;
  sellersDir: string;
}

const REGISTRY_SUBCOMMANDS = new Set(["publish", "list", "rollback"]);

export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "help", ...rest] = argv;
  const args: ParsedArgs = {
    command,
    positionals: [],
    out: "out/bundle",
    maxPages: 5,
    maxDepth: 2,
    port: 4173,
    allowedOrigins: [],
    authToken: process.env.XVOIS_AUTH_TOKEN,
    dataDir: ".xvois-data",
    sellersDir: "deploy/sellers",
    argsJson: "{}",
    grants: [],
    approve: false,
    json: false,
    allowLoopback: false,
  };
  let rateLimitMax: number | undefined;
  let rateLimitWindowMs = 60_000;
  let rateLimitDisabled = false;

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    const value = rest[index + 1];
    if (token === "--out" && value) {
      args.out = value;
      index += 1;
    } else if (token === "--max-pages" && value) {
      args.maxPages = Math.max(1, Math.min(20, Number(value) || 5));
      index += 1;
    } else if (token === "--max-depth" && value) {
      args.maxDepth = Math.max(0, Math.min(4, Number(value) || 2));
      index += 1;
    } else if (token === "--port" && value) {
      args.port = Math.max(1, Math.min(65535, Number(value) || 4173));
      index += 1;
    } else if (token === "--host" && value) {
      args.host = value;
      index += 1;
    } else if (token === "--allowed-origin" && value) {
      const trimmed = value.trim();
      if (trimmed) args.allowedOrigins.push(trimmed);
      index += 1;
    } else if (token === "--auth-token" && value) {
      args.authToken = value;
      index += 1;
    } else if (token === "--data-dir" && value) {
      args.dataDir = value;
      index += 1;
    } else if (token === "--api-operation" && value) {
      args.apiOperationId = value;
      index += 1;
    } else if (token === "--offer-ttl" && value) {
      args.offerTtlSeconds = Math.max(1, Math.min(315_360_000, Number(value) || 86_400));
      index += 1;
    } else if (token === "--max-offers" && value) {
      args.maxOffers = Math.max(1, Math.min(5000, Number(value) || 500));
      index += 1;
    } else if (token === "--args" && value) {
      args.argsJson = value;
      index += 1;
    } else if (token === "--grant" && value) {
      for (const scope of value.split(",")) {
        const trimmed = scope.trim();
        if (trimmed) args.grants.push(trimmed);
      }
      index += 1;
    } else if (token === "--model" && value) {
      args.model = value;
      index += 1;
    } else if (token === "--rate-limit") {
      if (value !== undefined) {
        const parsed = Number(value);
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 100_000) rateLimitMax = parsed;
        index += 1;
      }
    } else if (token === "--rate-limit-window") {
      if (value !== undefined) {
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 3600) rateLimitWindowMs = Math.round(parsed * 1000);
        index += 1;
      }
    } else if (token === "--no-rate-limit") {
      rateLimitDisabled = true;
    } else if (token === "--owner" && value) {
      args.owner = value;
      index += 1;
    } else if (token === "--domain-record" && value) {
      args.domainRecord = value;
      index += 1;
    } else if (token === "--approval-out" && value) {
      args.approvalOut = value;
      index += 1;
    } else if (token === "--registry" && value) {
      args.registryDir = value;
      index += 1;
    } else if (token === "--version" && value) {
      args.bundleVersion = value;
      index += 1;
    } else if (token === "--token" && value) {
      args.domainToken = value;
      index += 1;
    } else if (token === "--method" && value) {
      if (value === "well-known" || value === "dns-txt") args.domainMethod = value;
      index += 1;
    } else if (token === "--domain-out" && value) {
      args.domainOut = value;
      index += 1;
    } else if (token === "--valid-days" && value) {
      args.validDays = Math.max(1, Math.min(365, Math.floor(Number(value)) || 30));
      index += 1;
    } else if (token === "--sellers" && value) {
      args.sellersDir = value;
      index += 1;
    } else if (token === "--include-prices") {
      args.includePrices = true;
    } else if (token === "--require-approval") {
      args.requiresApproval = true;
    } else if (token === "--allow-loopback") {
      args.allowLoopback = true;
    } else if (token === "--approve") {
      args.approve = true;
    } else if (token === "--no-approve") {
      args.approve = false;
    } else if (token === "--json") {
      args.json = true;
    } else if (token && !token.startsWith("--")) {
      if (command === "registry" && args.subcommand === undefined && REGISTRY_SUBCOMMANDS.has(token)) {
        args.subcommand = token;
      } else {
        args.positionals.push(token);
      }
    }
  }

  if (rateLimitDisabled) args.rateLimit = false;
  else if (rateLimitMax !== undefined) args.rateLimit = { maxRequests: rateLimitMax, windowMs: rateLimitWindowMs };
  return args;
}
