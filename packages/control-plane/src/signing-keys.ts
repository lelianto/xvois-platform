import { execFileSync } from "node:child_process";
import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { XvoisError } from "@xvois/shared";
import { createCompactSigner, type CompactKeySigner } from "@xvois/trust";

export const KEYS_FILE = "control-plane-keys.json";
export const MASTER_KEY_ENV = "XVOIS_CONTROL_PLANE_MASTER_KEY";

export interface WorkspaceKeys {
  /** HMAC secret for local quotes. */
  signingSecret: string;
  /** Signs action consents and receipts. */
  signer: CompactKeySigner;
}

interface StoredKeys {
  signingSecret: string;
  consentPrivateKey: string;
}

/** Limits a file to the current user. On Windows the POSIX mode has no effect, so the ACL is replaced. */
export function restrictFile(file: string): void {
  chmodSync(file, 0o600);
  if (process.platform !== "win32") return;
  const user = process.env.USERNAME;
  try {
    if (!user) throw new Error("unknown user");
    const account = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${user}` : user;
    // Grant first: if the account cannot be resolved, inheritance stays on and nobody is locked out.
    execFileSync("icacls", [file, "/grant:r", `${account}:F`], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
    execFileSync("icacls", [file, "/inheritance:r"], { stdio: "ignore", windowsHide: true, timeout: 10_000 });
  } catch {
    process.emitWarning(`Could not restrict access to ${file}. Check its permissions.`);
  }
}

/**
 * Signing keys, kept apart from the main state. With `XVOIS_CONTROL_PLANE_MASTER_KEY` set, every workspace key is
 * derived from it and nothing is written to disk. Otherwise the keys live in `control-plane-keys.json`.
 *
 * `create` must run while the caller holds the state write lock, so two processes cannot replace each other's file.
 */
export class SigningKeys {
  private readonly file: string;
  private readonly masterKey: string | undefined;
  private readonly loaded = new Map<string, WorkspaceKeys>();

  constructor(dataDir: string, env: Record<string, string | undefined>) {
    this.file = join(dataDir, KEYS_FILE);
    const masterKey = env[MASTER_KEY_ENV]?.trim();
    if (masterKey && masterKey.length < 43) {
      throw new XvoisError(
        "CONFIG_ERROR",
        `${MASTER_KEY_ENV} must hold at least 32 random bytes as base64url or hex (43 characters or more).`,
      );
    }
    this.masterKey = masterKey || undefined;
  }

  create(workspaceIds: string[]): void {
    if (this.masterKey || workspaceIds.length === 0) return;
    const stored = this.readFile();
    for (const id of workspaceIds) {
      stored[id] ??= { signingSecret: randomBytes(32).toString("hex"), consentPrivateKey: randomBytes(32).toString("base64url") };
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    try {
      writeFileSync(temp, "", { mode: 0o600 });
      restrictFile(temp);
      writeFileSync(temp, `${JSON.stringify({ version: 1, workspaces: stored }, null, 2)}\n`);
      renameSync(temp, this.file);
    } finally {
      rmSync(temp, { force: true });
    }
  }

  get(workspaceId: string): WorkspaceKeys {
    const known = this.loaded.get(workspaceId);
    if (known) return known;
    const stored = this.masterKey ? this.derive(this.masterKey, workspaceId) : this.readFile()[workspaceId];
    if (!stored) {
      throw new XvoisError(
        "CONFIG_ERROR",
        `The signing keys of workspace ${workspaceId} are missing. Restore ${KEYS_FILE} from your backup, or set ${MASTER_KEY_ENV}.`,
      );
    }
    const keys = { signingSecret: stored.signingSecret, signer: createCompactSigner(stored.consentPrivateKey) };
    this.loaded.set(workspaceId, keys);
    return keys;
  }

  /** Differs per workspace, so a token that was read from public DNS is of no use to another workspace. */
  domainToken(workspaceId: string, domain: string): string {
    return createHmac("sha256", this.get(workspaceId).signingSecret).update(`xvois-domain-token/v1\n${domain}`).digest("hex").slice(0, 48);
  }

  private derive(masterKey: string, workspaceId: string): StoredKeys {
    const part = (purpose: string) => Buffer.from(hkdfSync("sha256", masterKey, workspaceId, `xvois-control-plane/${purpose}/v1`, 32));
    return { signingSecret: part("quote-hmac").toString("hex"), consentPrivateKey: part("consent-ed25519").toString("base64url") };
  }

  private readFile(): Record<string, StoredKeys> {
    if (!existsSync(this.file)) return {};
    let parsed: { version?: unknown; workspaces?: unknown };
    try {
      parsed = JSON.parse(readFileSync(this.file, "utf8")) as typeof parsed;
    } catch {
      throw new XvoisError("CONFIG_ERROR", `The signing key file is not readable JSON: ${this.file}`);
    }
    if (parsed?.version !== 1 || typeof parsed.workspaces !== "object" || parsed.workspaces === null) {
      throw new XvoisError("CONFIG_ERROR", `The signing key file has an unknown format: ${this.file}`);
    }
    const workspaces = parsed.workspaces as Record<string, Partial<StoredKeys>>;
    for (const keys of Object.values(workspaces)) {
      if (typeof keys?.signingSecret !== "string" || typeof keys.consentPrivateKey !== "string") {
        throw new XvoisError("CONFIG_ERROR", `The signing key file has an unknown format: ${this.file}`);
      }
    }
    return workspaces as Record<string, StoredKeys>;
  }
}
