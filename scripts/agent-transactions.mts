import { parseArgs } from "node:util";
import { createStoreFromEnv } from "@xvois/store";
import { createCheckoutAttribution } from "../apps/web/lib/server/checkout-attribution";
import { sellerCheckoutReader } from "../apps/web/lib/server/ucp-reconciliation";

try {
  const {
    values: { from, until, reconcile, "followup-days": followupDays },
  } = parseArgs({
    options: { from: { type: "string" }, until: { type: "string" }, reconcile: { type: "boolean" }, "followup-days": { type: "string" } },
  });
  if (process.env.XVOIS_STORE !== "sqlite" && process.env.XVOIS_STORE !== "firestore") {
    throw new Error("Set XVOIS_STORE to the deployment's persistent sqlite or firestore store.");
  }
  const store = createStoreFromEnv();
  try {
    const ledger = createCheckoutAttribution(store);
    if (reconcile) {
      const read = sellerCheckoutReader();
      if (!read) throw new Error("Configure the deployment's UCP seller partners before reconciling.");
      const result = await ledger.reconcile(read);
      console.log(JSON.stringify(result));
    } else {
      if (!validDate(from) || !validDate(until) || from >= until) {
        throw new Error("Pass UTC dates in YYYY-MM-DD format with --from before --until.");
      }
      const successfulAgentMediatedTransactions = await ledger.successful({ from, until });
      const days = Number(followupDays);
      if (followupDays !== undefined && (!Number.isSafeInteger(days) || days < 1 || days > 365)) {
        throw new Error("Pass --followup-days as an integer between 1 and 365.");
      }
      const crossAgent = followupDays === undefined ? undefined : await ledger.crossAgentRate({ from, until, days });
      console.log(JSON.stringify({ from, until, successfulAgentMediatedTransactions, ...(crossAgent && { crossAgent, followupDays: days }) }));
    }
  } finally {
    await store.close();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not read agent transactions.");
  process.exitCode = 1;
}

function validDate(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(`${value}T`);
}
