#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createProviderFromEnv } from "@xvois/ai";
import { auditSite, extractPage, safeFetchHtml } from "@xvois/compiler";
import { startControlServer } from "@xvois/control-plane";
import { listRegistryBundles, publishBundleToRegistry, rollbackRegistryBundle } from "@xvois/protocol-adapters";
import { invokeCapability, loadBundleDirectory } from "@xvois/runtime";
import { createDomainChallenge } from "@xvois/trust";
import { XvoisError, XVOIS_VERSION, redactText } from "@xvois/shared";
import { parseArgs, type ParsedArgs } from "./args.js";
import { isLoopbackBindHost } from "./http.js";
import { approveAgent, publishAgent, refreshAgents } from "./live-agent.js";
import { runMcpServer } from "./mcp.js";
import { approveBundleCapability, readDomainVerificationFile, readOfferApprovals, readPageApprovals, verifyDomain } from "./ownership.js";
import { checkBundleDirectory, compileSite } from "./pipeline.js";
import { startRuntimeServer } from "./serve.js";
import { startStudioServer } from "./studio.js";

function usage(): void {
  console.log(`XVOIS compiler and runtime (Phase 2)

Usage:
  xvois compile <url> [--out <dir>] [--api-operation <operationId>] [--max-pages <n>] [--max-depth <n>]
      [--offer-ttl <seconds>] [--max-offers <n>] [--allow-loopback]
  xvois check <bundle-dir>
  xvois serve <bundle-dir> [--port <n>] [--host <host>] [--allowed-origin <origin>] [--auth-token <token>] [--allow-loopback] [--model <id>]
  xvois studio [--port <n>] [--host <host>] [--allowed-origin <origin>] [--auth-token <token>] [--data-dir <dir>] [--max-pages <n>] [--max-depth <n>] [--allow-loopback]
  xvois control-plane [--port <n>] [--host <host>] [--allowed-origin <origin>] [--data-dir <dir>] [--allow-loopback]
  xvois audit <url> [--max-pages <n>] [--max-depth <n>] [--allow-loopback] [--json]
  xvois invoke <bundle-dir> <capability-id> --args '{"topic":"..."}' --grant site:read [--model <id>] [--allow-loopback]
  xvois mcp <bundle-dir> --grant site:read [--approve] [--model <id>] [--allow-loopback]
      [--rate-limit <calls-per-window>] [--rate-limit-window <seconds>] [--no-rate-limit]
  xvois domain-token <url> [--method well-known|dns-txt] [--json]
  xvois verify-domain <url> --token <token> [--method well-known|dns-txt] [--domain-out <file>] [--allow-loopback] [--json]
  xvois owner-approve <bundle-dir> <capability-id|offer-id> --owner <name> --domain-record <file> [--valid-days <n>]
      [--require-approval] [--approval-out <file>] [--json]
  xvois approve-agent <bundle-dir> --owner <name> --domain-record <file> [--include-prices] [--valid-days <n>] [--json]
  xvois publish-agent <bundle-dir> [--sellers <dir>] [--json]
  xvois refresh-agents [--sellers <dir>] [--max-pages <n>] [--json]
  xvois registry publish <bundle-dir> [--registry <dir>] [--version <semver>] [--json]
  xvois registry list [--registry <dir>] [--json]
  xvois registry rollback <name> <version> [--registry <dir>] [--json]
  xvois version

Notes:
  xvois studio hosts a local UI to compile a website and test the generated agent runtime.
  xvois control-plane hosts the local action control plane (handler registry, consent, idempotent runner).
  xvois audit scores agent readiness from deterministic discovery signals.
  xvois serve hosts the browser runtime. The visitor chooses DeepSeek or Gemini and enters their own API key in the browser.
  xvois invoke calls the configured LLM provider server-side using DEEPSEEK_API_KEY or GOOGLE_AI_STUDIO_API_KEY for read_page.
  xvois invoke <bundle-dir> quote_<offer-id> --grant site:quote prices an approved offer without a model. The quote is not signed.
  xvois owner-approve <bundle-dir> <offer-id> confirms a price. A later price change on the site cancels the approval.
  xvois approve-agent lets the agent quote the pages of a bundle. publish-agent puts it in the sellers folder, where the web
  server finds it. refresh-agents reads the sites again and stops using what changed.
  xvois mcp serves published capabilities to MCP clients over stdio. Every tool call requires its scope.
  api_read capabilities run a checked GET and return the response without a model call.
  Non-loopback hosts require --auth-token or XVOIS_AUTH_TOKEN.
  --allow-loopback is for local development and tests only.
`);
}

async function runCompile(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing URL. Example: xvois compile https://example.com");
    return 1;
  }
  const outDir = resolve(args.out);
  const offerApprovals = await readOfferApprovals(outDir);
  const pageApprovals = await readPageApprovals(outDir);
  const result = await compileSite(target, {
    ...(offerApprovals ? { offerApprovals } : {}),
    ...(pageApprovals ? { pageApprovals } : {}),
    maxPages: args.maxPages,
    maxDepth: args.maxDepth,
    allowLoopback: args.allowLoopback,
    ...(args.apiOperationId ? { apiOperationId: args.apiOperationId } : {}),
    ...(args.offerTtlSeconds !== undefined ? { offerTtlSeconds: args.offerTtlSeconds } : {}),
    ...(args.maxOffers !== undefined ? { maxOffers: args.maxOffers } : {}),
  });

  for (const [relative, content] of Object.entries(result.artifacts)) {
    const filePath = resolve(outDir, relative);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, content, "utf8");
  }

  console.log(`Site: ${result.bundle.site.title} (${result.bundle.site.url})`);
  console.log(`Pages crawled: ${result.crawl.snapshots.length}, skipped: ${result.crawl.skipped.length}`);
  console.log(
    `Robots.txt: ${result.crawl.robots.present ? `present (${result.crawl.robots.disallowed.length} disallow rules)` : "absent"}`,
  );
  console.log("Discovery adapters:");
  for (const adapter of result.discovery.adapters) {
    console.log(
      `  - ${adapter.adapter} [${adapter.status}] ${adapter.detail}${adapter.findings.length > 0 ? ` (${adapter.findings.slice(0, 4).join(", ")}${adapter.findings.length > 4 ? ", ..." : ""})` : ""}`,
    );
  }
  console.log(`Capabilities discovered: ${result.capabilities.length}`);
  for (const capability of result.capabilities) {
    const gate = result.gates[capability.id];
    console.log(
      `  - ${capability.id} [${capability.status}, risk=${capability.riskLevel}, source=${capability.source.adapter}, ir=${capability.irVersion}] ${gate?.ok ? "PUBLISHED" : `HELD: ${gate?.reasons.join(" ")}`}`,
    );
  }
  for (const skipped of result.skippedDiscoveries) {
    console.log(`  - skipped: ${skipped.reason} (${skipped.url})`);
  }
  console.log(`Published in bundle: ${result.bundle.capabilities.length}, held back: ${result.bundle.heldBack.length}`);
  const quoteOnlyOffers = result.offers.filter((offer) => offer.price.priceType === "quote_only").length;
  console.log(`Offers extracted: ${result.offers.length} (${quoteOnlyOffers} quote_only)`);
  for (const { offerId, reasons } of result.droppedApprovals) {
    console.warn(`WARNING: the owner approval of ${offerId} no longer counts. ${reasons.join(" ")}`);
  }
  for (const { url, reasons } of result.droppedPageApprovals) {
    console.warn(`WARNING: the agent no longer quotes ${url}. ${reasons.join(" ")}`);
  }
  console.log(`Artifact check: ${result.artifactCheck.ok ? "OK" : `FAILED: ${result.artifactCheck.issues.join("; ")}`}`);
  console.log(`Wrote ${Object.keys(result.artifacts).length} files to ${outDir}`);
  return result.artifactCheck.ok ? 0 : 1;
}

async function runCheck(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing bundle directory.");
    return 1;
  }
  const check = await checkBundleDirectory(target);
  if (check.ok) {
    console.log("OK: bundle artifacts are valid.");
    return 0;
  }
  for (const issue of check.issues) console.error(`ERROR: ${issue}`);
  return 1;
}

function warnIfExposed(host?: string, allowedOrigins: string[] = []): void {
  if (!host) return;
  if (!isLoopbackBindHost(host)) {
    const origins = allowedOrigins.length > 0 ? ` Allowed origins: ${allowedOrigins.join(", ")}.` : "";
    console.warn(
      `WARNING: server is bound to non-loopback host "${host}". An auth token is required; use --allowed-origin for browser access.${origins}`,
    );
  }
}

async function runAudit(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing URL. Example: xvois audit https://example.com");
    return 1;
  }
  const audit = await auditSite(target, {
    maxPages: args.maxPages,
    maxDepth: args.maxDepth,
    allowLoopback: args.allowLoopback,
  });
  if (args.json) {
    console.log(JSON.stringify(audit, null, 2));
    return 0;
  }
  console.log(`Agent readiness: ${audit.url}`);
  console.log(`Score: ${audit.score}/${audit.maxScore}`);
  for (const check of audit.checks) {
    console.log(`  [${check.passed ? "PASS" : "MISS"}] ${check.label} (+${check.weight}) ${check.detail}`);
  }
  return 0;
}

async function runServe(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing bundle directory. Example: xvois serve out/bundle");
    return 1;
  }
  warnIfExposed(args.host, args.allowedOrigins);
  const provider = createProviderFromEnv({ ...(args.model ? { model: args.model } : {}) });
  const runtime = await startRuntimeServer(target, {
    port: args.port,
    host: args.host,
    allowedOrigins: args.allowedOrigins,
    authToken: args.authToken,
    allowLoopback: args.allowLoopback,
    ...(provider ? { a2a: { provider } } : {}),
  });
  console.log(`XVOIS runtime: ${runtime.url}`);
  console.log(
    `Bundle: ${runtime.bundle.manifest.name} (${runtime.bundle.capabilities.length} published, ${runtime.bundle.heldBack.length} held back)`,
  );
  console.log("Open the URL in a browser. Choose DeepSeek or Gemini and enter your own API key there. Press Ctrl+C to stop.");
  await new Promise<void>((resolveWait) => {
    const stop = () => {
      void runtime.close().finally(resolveWait);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function runStudio(args: ParsedArgs): Promise<number> {
  warnIfExposed(args.host, args.allowedOrigins);
  const studio = await startStudioServer({
    port: args.port,
    host: args.host,
    allowedOrigins: args.allowedOrigins,
    authToken: args.authToken,
    allowLoopback: args.allowLoopback,
    maxPages: args.maxPages,
    maxDepth: args.maxDepth,
    dataDir: args.dataDir,
  });
  console.log(`XVOIS Studio: ${studio.url}`);
  console.log(`Data directory: ${studio.dataDir}`);
  console.log("Open the URL in a browser, enter a public website URL, and test the generated agent. Press Ctrl+C to stop.");
  await new Promise<void>((resolveWait) => {
    const stop = () => {
      void studio.close().finally(resolveWait);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function runControlPlane(args: ParsedArgs): Promise<number> {
  warnIfExposed(args.host, args.allowedOrigins);
  const control = await startControlServer({
    dataDir: resolve(args.dataDir),
    port: args.port,
    host: args.host,
    allowedOrigins: args.allowedOrigins,
    allowLoopback: args.allowLoopback,
  });
  console.log(`XVOIS control plane: ${control.url}`);
  if (control.controlPlane.countWorkspaces() === 0) {
    const boot = control.controlPlane.bootstrapWorkspace("Local workspace");
    console.log(`Workspace: ${boot.workspaceId}`);
    console.log(`Owner token (shown once, store it safely): ${boot.ownerToken}`);
    console.log(`Agent token (shown once, store it safely): ${boot.agentToken}`);
  } else {
    console.log(`Data directory: ${resolve(args.dataDir)} (existing workspace state loaded)`);
  }
  console.log(
    "API: /api/actions, /api/bundles, /api/domains/challenge, /api/domains/verify, /api/handlers, /api/policies/:capabilityId, /api/tasks, /api/consents, /api/audit. Press Ctrl+C to stop.",
  );
  await new Promise<void>((resolveWait) => {
    const stop = () => {
      void control.close().finally(resolveWait);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function runInvoke(args: ParsedArgs): Promise<number> {
  const [bundleDir, capabilityId] = args.positionals;
  if (!bundleDir || !capabilityId) {
    console.error('ERROR: usage: xvois invoke <bundle-dir> <capability-id> --args \'{"topic":"..."}\' --grant site:read');
    return 1;
  }
  let parsedArgs: unknown;
  try {
    parsedArgs = JSON.parse(args.argsJson) as unknown;
  } catch {
    console.error("ERROR: --args must be valid JSON.");
    return 1;
  }
  const bundle = await loadBundleDirectory(bundleDir);
  if (bundle.issues.length > 0) {
    for (const issue of bundle.issues) console.error(`ERROR: ${issue}`);
    return 1;
  }
  const target = [...bundle.capabilities, ...bundle.heldBack].find((item) => item.id === capabilityId);
  const needsModel = !target || (target.invocation.kind !== "api_read" && target.invocation.kind !== "quote");
  const provider = createProviderFromEnv({ ...(args.model ? { model: args.model } : {}) });
  if (needsModel && !provider) {
    console.error(
      "ERROR: No model provider is configured. Set DEEPSEEK_API_KEY or GOOGLE_AI_STUDIO_API_KEY (or XVOIS_LLM_PROVIDER with XVOIS_LLM_API_KEY) for xvois invoke.",
    );
    return 1;
  }
  const outcome = await invokeCapability({
    bundle,
    capabilityId,
    args: parsedArgs,
    grantedScopes: args.grants,
    userConfirmed: args.approve,
    ...(provider ? { provider } : {}),
    loadPage: async (pageUrl) => {
      const fetched = await safeFetchHtml(pageUrl, { allowLoopback: args.allowLoopback });
      const page = extractPage(fetched.body, fetched.url);
      return { url: fetched.url, title: page.title, text: page.text };
    },
    loadApi: async (apiUrl) => {
      const fetched = await safeFetchHtml(apiUrl, {
        allowLoopback: args.allowLoopback,
        allowedContentTypes: ["application/json", "text/plain"],
        maxBytes: 200_000,
        maxRedirects: 2,
      });
      return { url: fetched.url, status: fetched.status, contentType: fetched.contentType, text: fetched.body };
    },
  });

  for (const event of outcome.events) {
    console.log(`[${event.at}] ${event.type}: ${event.detail}`);
  }
  if (!outcome.ok) {
    console.error(`FAILED [${outcome.error?.code ?? "UNKNOWN"}]: ${redactText(outcome.error?.message ?? "Invocation failed.")}`);
    return 1;
  }
  console.log(`Answer: ${outcome.answer}`);
  console.log(`Source: ${outcome.sourceUrl}`);
  if (outcome.usage)
    console.log(
      `Usage: input=${outcome.usage.inputTokens} output=${outcome.usage.outputTokens} model=${outcome.model ?? provider?.model ?? "unknown"}`,
    );
  return 0;
}

async function runMcp(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing bundle directory. Example: xvois mcp out/bundle --grant site:read");
    return 1;
  }
  if (args.grants.length === 0) {
    console.error("WARNING: no scopes granted. Every tools/call will be denied. Pass --grant site:read.");
  }
  await runMcpServer({
    bundleDir: target,
    grantedScopes: args.grants,
    userConfirmed: args.approve,
    allowLoopback: args.allowLoopback,
    ...(args.model ? { model: args.model } : {}),
    ...(args.rateLimit === undefined ? {} : { rateLimit: args.rateLimit }),
  });
  return 0;
}

async function runDomainToken(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing site URL. Example: xvois domain-token https://example.com");
    return 1;
  }
  const challenge = createDomainChallenge(target, {
    method: args.domainMethod ?? "well-known",
    ...(args.domainToken ? { token: args.domainToken } : {}),
  });
  if (args.json) {
    console.log(JSON.stringify(challenge, null, 2));
    return 0;
  }
  console.log(`Domain: ${challenge.domain}`);
  console.log(`Method: ${challenge.method}`);
  console.log(`Token: ${challenge.token}`);
  if (challenge.method === "well-known") {
    console.log(`Publish this file: https://${challenge.domain}${challenge.wellKnownPath}`);
    console.log(`Content: ${challenge.wellKnownContent}`);
  } else {
    console.log(`Publish this DNS TXT record: ${challenge.dnsRecordName}`);
    console.log(`Value: ${challenge.dnsRecordValue}`);
  }
  console.log(`Then run: xvois verify-domain ${target} --token ${challenge.token} --method ${challenge.method}`);
  return 0;
}

async function runVerifyDomain(args: ParsedArgs): Promise<number> {
  const target = args.positionals[0];
  if (!target) {
    console.error("ERROR: missing site URL. Example: xvois verify-domain https://example.com --token <token>");
    return 1;
  }
  const token = args.domainToken;
  if (!token) {
    console.error("ERROR: --token is required. Create one with xvois domain-token <url>.");
    return 1;
  }
  const record = await verifyDomain({
    siteUrl: target,
    token,
    method: args.domainMethod ?? "well-known",
    allowLoopback: args.allowLoopback,
  });
  if (args.domainOut) {
    await writeFile(resolve(args.domainOut), JSON.stringify(record, null, 2), "utf8");
  }
  if (args.json) {
    console.log(JSON.stringify(record, null, 2));
  } else {
    console.log(`Domain verified: ${record.domain} (${record.method}) at ${record.verifiedAt}`);
    if (args.domainOut) console.log(`Wrote verification record to ${args.domainOut}`);
  }
  return 0;
}

async function runOwnerApprove(args: ParsedArgs): Promise<number> {
  const [bundleDir, capabilityId] = args.positionals;
  if (!bundleDir || !capabilityId) {
    console.error(
      "ERROR: usage: xvois owner-approve <bundle-dir> <capability-id|offer-id> --owner <name> --domain-record <file> [--valid-days <n>] [--require-approval]",
    );
    return 1;
  }
  if (!args.owner) {
    console.error("ERROR: --owner is required.");
    return 1;
  }
  if (!args.domainRecord) {
    console.error("ERROR: --domain-record is required. Verify the domain first with xvois verify-domain.");
    return 1;
  }
  const domainVerification = await readDomainVerificationFile(args.domainRecord);
  const result = await approveBundleCapability({
    bundleDir,
    capabilityId,
    owner: args.owner,
    domainVerification,
    requiresApproval: args.requiresApproval ?? false,
    ...(args.validDays !== undefined ? { validDays: args.validDays } : {}),
  });
  if (args.approvalOut) {
    await writeFile(resolve(args.approvalOut), JSON.stringify(result.approval, null, 2), "utf8");
  }
  if (args.json) {
    console.log(
      JSON.stringify(
        { capability: result.capability, approval: result.approval, ...(result.offer ? { offer: result.offer } : {}) },
        null,
        2,
      ),
    );
  } else {
    if (result.offer) {
      console.log(`Owner approved offer ${result.offer.id} until ${result.offer.validUntil}.`);
      if (!result.offer.quote.ok) console.warn(`WARNING: agents cannot ask for a quote yet. ${result.offer.quote.reasons.join(" ")}`);
    }
    console.log(`Owner confirmed ${result.capability.id} (status=${result.capability.status}) for ${result.approval.domain}.`);
    if (args.approvalOut) console.log(`Wrote approval record to ${args.approvalOut}`);
  }
  return 0;
}

async function runApproveAgent(args: ParsedArgs): Promise<number> {
  const bundleDir = args.positionals[0];
  if (!bundleDir || !args.owner || !args.domainRecord) {
    console.error("ERROR: usage: xvois approve-agent <bundle-dir> --owner <name> --domain-record <file> [--include-prices]");
    return 1;
  }
  const result = await approveAgent({
    bundleDir,
    owner: args.owner,
    domainVerification: await readDomainVerificationFile(args.domainRecord),
    includePrices: args.includePrices ?? false,
    ...(args.validDays !== undefined ? { validDays: args.validDays } : {}),
  });
  if (args.json) {
    console.log(JSON.stringify(result, null, 2));
    return 0;
  }
  console.log(`Approved until ${result.expiresAt}:`);
  for (const url of result.pages) console.log(`  - page ${url}`);
  for (const id of result.offerIds) console.log(`  - price ${id}`);
  return 0;
}

async function runPublishAgent(args: ParsedArgs): Promise<number> {
  const bundleDir = args.positionals[0];
  if (!bundleDir) {
    console.error("ERROR: usage: xvois publish-agent <bundle-dir> [--sellers <dir>]");
    return 1;
  }
  const result = await publishAgent({ bundleDir, sellersDir: args.sellersDir });
  if (args.json) console.log(JSON.stringify(result, null, 2));
  else console.log(`Published the agent of ${result.domain} in ${result.dir}. Its address is /agents/${result.domain}/agent-card.json`);
  return 0;
}

/** Exits with 1 when a site could not be read, so a scheduled run shows it. */
async function runRefreshAgents(args: ParsedArgs): Promise<number> {
  const results = await refreshAgents({ sellersDir: args.sellersDir, compile: { maxPages: args.maxPages, maxDepth: args.maxDepth } });
  if (args.json) console.log(JSON.stringify(results, null, 2));
  else
    for (const { domain, status, notes } of results) {
      console.log(`${domain}: ${status === "updated" ? "read again" : "not read, earlier data kept"}`);
      for (const note of notes) console.log(`  - ${note}`);
    }
  return results.some(({ status }) => status === "kept") ? 1 : 0;
}

async function runRegistry(args: ParsedArgs): Promise<number> {
  const registryDir = args.registryDir ? resolve(args.registryDir) : resolve(args.dataDir, "registry");
  if (args.subcommand === "publish") {
    const bundleDir = args.positionals[0];
    if (!bundleDir) {
      console.error("ERROR: usage: xvois registry publish <bundle-dir> [--registry <dir>] [--version <semver>]");
      return 1;
    }
    const result = await publishBundleToRegistry({
      registryDir,
      bundleDir,
      ...(args.bundleVersion ? { version: args.bundleVersion } : {}),
    });
    if (args.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Published ${result.name}@${result.version} (${result.entry.contentHash.slice(0, 12)})`);
      console.log(`Current: ${result.current}`);
    }
    return 0;
  }
  if (args.subcommand === "list") {
    const index = await listRegistryBundles(registryDir);
    if (args.json) {
      console.log(JSON.stringify(index, null, 2));
      return 0;
    }
    const names = Object.keys(index.bundles).sort();
    if (names.length === 0) {
      console.log("Registry is empty.");
      return 0;
    }
    for (const name of names) {
      const bundle = index.bundles[name];
      if (!bundle) continue;
      const versions = bundle.versions.map((entry) => `${entry.version}(${entry.contentHash.slice(0, 8)})`).join(", ");
      console.log(`${name} current=${bundle.current} versions=${versions}`);
    }
    return 0;
  }
  if (args.subcommand === "rollback") {
    const [name, version] = args.positionals;
    if (!name || !version) {
      console.error("ERROR: usage: xvois registry rollback <name> <version>");
      return 1;
    }
    const bundle = await rollbackRegistryBundle({ registryDir, name, version });
    if (args.json) console.log(JSON.stringify(bundle, null, 2));
    else console.log(`Rolled back ${bundle.name} to ${bundle.current}`);
    return 0;
  }
  console.error("ERROR: usage: xvois registry <publish|list|rollback> ...");
  return 1;
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  try {
    switch (args.command) {
      case "compile":
        return await runCompile(args);
      case "check":
        return await runCheck(args);
      case "serve":
        return await runServe(args);
      case "studio":
        return await runStudio(args);
      case "control-plane":
        return await runControlPlane(args);
      case "audit":
        return await runAudit(args);
      case "invoke":
        return await runInvoke(args);
      case "mcp":
        return await runMcp(args);
      case "domain-token":
        return await runDomainToken(args);
      case "verify-domain":
        return await runVerifyDomain(args);
      case "owner-approve":
        return await runOwnerApprove(args);
      case "approve-agent":
        return await runApproveAgent(args);
      case "publish-agent":
        return await runPublishAgent(args);
      case "refresh-agents":
        return await runRefreshAgents(args);
      case "registry":
        return await runRegistry(args);
      case "version":
        console.log(`xvois ${XVOIS_VERSION}`);
        return 0;
      default:
        usage();
        return args.command === "help" ? 0 : 1;
    }
  } catch (error) {
    if (error instanceof XvoisError) {
      console.error(`ERROR [${error.code}]: ${redactText(error.message)}`);
    } else {
      console.error(`ERROR: ${redactText(error instanceof Error ? error.message : String(error))}`);
    }
    return 1;
  }
}

process.exitCode = await main();
