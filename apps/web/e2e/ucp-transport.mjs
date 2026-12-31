import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";

const merchant = new URL(process.env.XVOIS_E2E_UCP_MERCHANT);
const site = new URL(process.env.XVOIS_PUBLIC_URL);
if (process.env.K_SERVICE || site.hostname !== "127.0.0.1" || merchant.hostname !== "127.0.0.1" || merchant.protocol !== "http:") {
  throw new Error("The UCP fixture transport requires a local browser test server.");
}

// Only the fixture hostname and its two server-to-server paths are handled here.
// The application still runs the production checkout validation and sends the normal seller headers and body.
const host = "acmemail.example";
const origin = `https://${host}`;
const lookup = dns.lookup;
dns.lookup = (hostname, options) => {
  if (hostname !== host) return lookup(hostname, options);
  const address = { address: "1.1.1.1", family: 4 };
  return Promise.resolve(options?.all ? [address] : address);
};
const request = https.request;
https.request = (...args) => {
  const [url, options, callback] = args;
  const fixturePath =
    url instanceof URL &&
    url.origin === origin &&
    (url.pathname === "/.well-known/jwks.json" || /^\/test-ucp\/checkout-sessions(?:\/[\w-]+)?$/.test(url.pathname));
  if (!fixturePath) return request(...args);
  return http.request(new URL(url.pathname, merchant), { ...options, lookup: undefined }, callback);
};
