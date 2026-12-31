import { parseArgs } from "node:util";
import { validateUcpSeller } from "../apps/web/lib/server/ucp-seller-validation";

try {
  const { values } = parseArgs({
    options: {
      seller: { type: "string" },
      item: { type: "string" },
      amount: { type: "string" },
      currency: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log("Usage: npm run xvois:ucp:check -- --seller merchant.example [--item item-id --amount MINOR_UNITS --currency IDR]");
    console.log("Set XVOIS_UCP_VALIDATION_KEY for the optional unpaid checkout probe.");
  } else {
    if (!values.seller) throw new Error("Provide the public merchant domain with --seller.");
    if (!values.item && (values.amount || values.currency)) throw new Error("Provide --item to probe a checkout.");
    await validateUcpSeller({
      seller: values.seller, item: values.item, amount: values.amount === undefined ? undefined : Number(values.amount),
      currency: values.currency, key: process.env.XVOIS_UCP_VALIDATION_KEY, profileOrigin: process.env.XVOIS_UCP_PROFILE_ORIGIN,
    }, undefined, (step) => console.log(`PASS ${step}`));
    console.log("UCP seller validation passed. No payment was submitted.");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "UCP seller validation failed.");
  process.exitCode = 1;
}
