import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { redactText, XvoisError } from "@xvois/shared";
import type { Store, StoreDocument } from "@xvois/store";
import { systemClock, toDocument } from "./documents.js";
import type { OutboxRecord, OutboxStatus } from "./outbox.js";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** Wait after each failed attempt, as Standard Webhooks suggests. One more failure ends the delivery. */
export const WEBHOOK_RETRY_DELAYS_MS: readonly number[] = [5 * SECOND, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 5 * HOUR, 10 * HOUR, 10 * HOUR];
const SEND_TIMEOUT_MS = 10 * SECOND;
/** Longer than a send may take. After it, another dispatcher may assume that this one died. */
const LEASE_MS = MINUTE;
const PAGE = 100;

export interface WebhookRequest {
  url: string;
  method: "POST";
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

/** Must check and pin the address, stop at `timeoutMs`, and return redirects instead of following them. */
export type WebhookSender = (request: WebhookRequest) => Promise<{ status: number }>;

/** What `webhook_endpoints` holds, under the seller domain. Each seller has one endpoint. */
export interface WebhookEndpointRecord extends StoreDocument {
  sellerDomain: string;
  url: string;
  secret: string;
  createdAt: string;
}

export interface DispatchResult {
  attempted: number;
  delivered: number;
  retrying: number;
  failed: number;
  skipped: number;
}

function secretBytes(secret: string): Buffer {
  const match = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret);
  if (!match?.[1]) throw new XvoisError("CONFIG_ERROR", "A webhook secret must be whsec_ followed by base64.");
  return Buffer.from(match[1], "base64");
}

function signatureBytes(body: string, secret: string, id: string, timestamp: string): Buffer {
  return createHmac("sha256", secretBytes(secret)).update(`${id}.${timestamp}.${body}`, "utf8").digest();
}

/** `timestamp` is the time of the attempt, in seconds. */
export function signStandardWebhook(
  body: string,
  secret: string,
  { id, timestamp }: { id: string; timestamp: number },
): Record<"webhook-id" | "webhook-timestamp" | "webhook-signature", string> {
  return {
    "webhook-id": id,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": `v1,${signatureBytes(body, secret, id, String(timestamp)).toString("base64")}`,
  };
}

/** For receivers. `headers` must have lowercase names, as Node gives them. */
export function verifyStandardWebhook(
  body: string,
  headers: Record<string, string | string[] | undefined>,
  secret: string,
  options: { now?: string; toleranceSeconds?: number } = {},
): boolean {
  const { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": signatures } = headers;
  if (typeof id !== "string" || typeof timestamp !== "string" || typeof signatures !== "string") return false;
  const age = Date.parse(options.now ?? systemClock()) / SECOND - Number(timestamp);
  if (!/^\d+$/.test(timestamp) || Math.abs(age) > (options.toleranceSeconds ?? 300)) return false;
  const expected = signatureBytes(body, secret, id, timestamp);
  return signatures.split(" ").some((entry) => {
    const [version, value] = entry.split(",");
    const actual = Buffer.from(value ?? "", "base64");
    return version === "v1" && actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

/** Delivers `outbox` records at least once. A receiver drops repeats by `webhook-id`. */
export class WebhookDispatcher {
  private readonly store: Store;
  private readonly now: () => string;
  private readonly send: WebhookSender;
  private readonly allowHttp: boolean;

  constructor(options: {
    store: Store;
    now?: () => string;
    send: WebhookSender;
    /** Only for local development and tests. */
    allowHttp?: boolean;
  }) {
    if (typeof options.send !== "function") throw new XvoisError("CONFIG_ERROR", "A guarded webhook sender is required.");
    this.store = options.store;
    this.now = options.now ?? systemClock;
    this.send = options.send;
    this.allowHttp = options.allowHttp ?? false;
  }

  /** Replaces the endpoint of the seller and its secret. This is the only time the secret is returned. */
  async registerEndpoint(input: { sellerDomain: string; url: string }): Promise<{ url: string; secret: string }> {
    const parsed = URL.canParse(input.url) ? new URL(input.url) : undefined;
    const allowed = parsed?.protocol === "https:" || (this.allowHttp && parsed?.protocol === "http:");
    if (!parsed || !allowed || parsed.username || parsed.password) {
      throw new XvoisError("INVALID_URL", "A webhook endpoint must be an https URL without credentials.");
    }
    const sellerDomain = input.sellerDomain.toLowerCase();
    const secret = `whsec_${randomBytes(32).toString("base64")}`;
    const record: WebhookEndpointRecord = { sellerDomain, url: parsed.href, secret, createdAt: this.now() };
    await this.store.transaction(async (tx) => tx.set("webhook_endpoints", sellerDomain, toDocument(record)));
    return { url: parsed.href, secret };
  }

  async removeEndpoint(input: { sellerDomain: string }): Promise<void> {
    await this.store.transaction(async (tx) => tx.delete("webhook_endpoints", input.sellerDomain.toLowerCase()));
  }

  /** Attempts at most `limit` due deliveries, oldest first. A broken record does not stop the rest, but its error is thrown at the end. */
  async dispatch(limit = 50): Promise<DispatchResult> {
    const result: DispatchResult = { attempted: 0, delivered: 0, retrying: 0, failed: 0, skipped: 0 };
    const errors: unknown[] = [];
    let after: string | undefined;
    let done = false;
    while (!done) {
      const page = await this.store.list<OutboxRecord>("outbox", {
        where: { field: "status", value: "pending" },
        limit: PAGE,
        ...(after === undefined ? {} : { after }),
      });
      for (const { id, data } of page) {
        if (result.attempted >= limit) break;
        after = id;
        if (Date.parse(data.nextAttemptAt) > Date.parse(this.now())) continue;
        try {
          const claim = await this.claim(id);
          if (claim === "skipped" || claim === "failed") result[claim] += 1;
          else if (claim) {
            result.attempted += 1;
            const status = await this.deliver(id, claim);
            result[status === "pending" ? "retrying" : status] += 1;
          }
        } catch (error) {
          errors.push(error);
        }
      }
      done = page.length < PAGE || result.attempted >= limit;
    }
    if (errors.length > 0) throw errors[0];
    return result;
  }

  /** Counts the attempt and hides the record from other dispatchers until the lease ends. */
  private async claim(id: string): Promise<{ record: OutboxRecord; endpoint: WebhookEndpointRecord } | "skipped" | "failed" | undefined> {
    return this.store.transaction(async (tx) => {
      const current = await tx.get<OutboxRecord>("outbox", id);
      const now = Date.parse(this.now());
      if (!current || current.status !== "pending" || Date.parse(current.nextAttemptAt) > now) return undefined;
      const endpoint = await tx.get<WebhookEndpointRecord>("webhook_endpoints", current.sellerDomain);
      // The attempts can be used up here only when a dispatcher died during the last one.
      const ended = !endpoint ? "skipped" : current.attempts > WEBHOOK_RETRY_DELAYS_MS.length ? "failed" : undefined;
      if (ended || !endpoint) {
        tx.set("outbox", id, { ...current, status: ended ?? "skipped" });
        return ended;
      }
      const record = { ...current, attempts: current.attempts + 1, nextAttemptAt: new Date(now + LEASE_MS).toISOString() };
      tx.set("outbox", id, record);
      return { record, endpoint };
    });
  }

  private async deliver(
    id: string,
    claim: { record: OutboxRecord; endpoint: WebhookEndpointRecord },
  ): Promise<Exclude<OutboxStatus, "skipped">> {
    const { record, endpoint } = claim;
    const body = JSON.stringify(record.event);
    let lastStatus: number | undefined;
    let lastError: string | undefined;
    try {
      const timestamp = Math.floor(Date.parse(this.now()) / SECOND);
      const headers = { "content-type": "application/json", ...signStandardWebhook(body, endpoint.secret, { id, timestamp }) };
      lastStatus = (await this.send({ url: endpoint.url, method: "POST", headers, body, timeoutMs: SEND_TIMEOUT_MS })).status;
      if (lastStatus < 200 || lastStatus > 299) lastError = `The endpoint answered with status ${lastStatus}.`;
    } catch (error) {
      lastError = redactText(error instanceof Error ? error.message : "The request failed.").slice(0, 300);
    }

    const delay = WEBHOOK_RETRY_DELAYS_MS[record.attempts - 1];
    const status = lastError === undefined ? "delivered" : delay === undefined ? "failed" : "pending";
    await this.store.transaction(async (tx) => {
      const current = await tx.get<OutboxRecord>("outbox", id);
      // Gone with its order, or taken over by another dispatcher after the lease ended.
      if (!current || current.status !== "pending" || current.attempts !== record.attempts) return;
      const nextAttemptAt = new Date(Date.parse(this.now()) + (delay ?? 0)).toISOString();
      tx.set("outbox", id, toDocument({ ...current, status, nextAttemptAt, lastStatus, lastError }));
    });
    return status;
  }
}
