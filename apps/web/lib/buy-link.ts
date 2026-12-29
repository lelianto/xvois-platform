import { readBuyLink } from "@xvois/onboarding/buy-links";

export const BUY_NOTE = "You buy from the seller, not from XVOIS. Check the price there before you pay.";

export interface BuyAction {
  href: string;
  /** Names the place, because it is often another website than the one of the seller. */
  label: string;
  /** False for an email address, which opens no page. */
  newTab: boolean;
}

/** What the button for an approved address says. Undefined for an address that an owner could not save. */
export function buyAction(address: string | undefined): BuyAction | undefined {
  if (!address) return undefined;
  let href: string;
  try {
    href = readBuyLink(address);
  } catch {
    return undefined;
  }
  const url = new URL(href);
  if (url.protocol === "mailto:") return { href, label: `Email ${url.pathname}`, newTab: false };
  const number = url.hostname === "wa.me" ? /^\/(\d+)$/.exec(url.pathname)?.[1] : undefined;
  return { href, label: number ? `WhatsApp +${number}` : `Continue at ${url.hostname}`, newTab: true };
}
