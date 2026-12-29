/** A public host name. Strict, because it becomes part of a security header. */
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** The public page of an agent, where people ask it. */
export const agentPath = (domain: string): string => `/agents/${encodeURIComponent(domain)}`;

/**
 * Where visitors get a quote from one seller. Link to it, and to `/quote-desk` which can lead to it, with a plain `<a>`.
 * The browser may read the seller's key only under the policy that comes with this page, and `<Link>` keeps the old one.
 */
export function quotePath(domain: string, offerId?: string): string {
  const path = `${agentPath(domain)}/quote`;
  return offerId ? `${path}?${new URLSearchParams({ offer: offerId })}` : path;
}

export const demoPaymentPath = (seller: string, offer: string): string => `/demo/payment?${new URLSearchParams({ seller, offer })}`;

/** The seller whose key the page at this path must read. Undefined for every other page. */
export function sellerOfQuotePath(pathname: string): string | undefined {
  const host = /^\/agents\/([^/]+)\/quote\/?$/.exec(pathname)?.[1];
  return host && HOST.test(host) ? host : undefined;
}
