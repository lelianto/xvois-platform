import { CHECKOUT_CAPABILITY, UCP_VERSION } from "@/lib/ucp-checkout";

const versionedSpec = `https://ucp.dev/${UCP_VERSION}`;

export const ucpDiscoveryExample = JSON.stringify(
  {
    ucp: {
      version: UCP_VERSION,
      services: {
        "dev.ucp.shopping": [
          {
            version: UCP_VERSION,
            spec: `${versionedSpec}/specification/overview`,
            transport: "rest",
            schema: `${versionedSpec}/services/shopping/rest.openapi.json`,
            endpoint: "[the-website-url]/[ucp-base-path]",
          },
        ],
      },
      capabilities: {
        [CHECKOUT_CAPABILITY]: [
          {
            version: UCP_VERSION,
            spec: `${versionedSpec}/specification/shopping/checkout`,
            schema: `${versionedSpec}/schemas/shopping/checkout.json`,
          },
        ],
      },
      payment_handlers: {},
    },
  },
  null,
  2,
);

export const ucpProfileCheck = 'npm run xvois:ucp:check -- --seller "[seller-domain]"';
