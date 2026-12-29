import { XvoisError } from "@xvois/shared";

/** Where a buyer goes on. XVOIS shows the address and takes no part in what happens there. */
export interface BuyLinks {
  /** For every price without an address of its own. */
  general?: string;
  /** By the id of the price. */
  offers: Record<string, string>;
}

/** Where a buyer of this price goes on: its own address, or else the one for all prices. */
export const buyLinkFor = (links: BuyLinks | undefined, offerId: string): string | undefined =>
  links && (Object.hasOwn(links.offers, offerId) ? links.offers[offerId] : links.general);

const LOCAL_NAMES = /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|test|invalid)$/;
/** At least two parts, and an end that is a word. The URL parser turns every way to write an IP address into digits. */
const PUBLIC_NAME = /^(?:[a-z0-9_-]+\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/;

const wrong = (message: string) => new XvoisError("VALIDATION_FAILED", message);

function publicHost(url: URL): string {
  const host = url.hostname;
  if (!PUBLIC_NAME.test(host) || LOCAL_NAMES.test(host))
    throw wrong("Buyers cannot reach this address. Use the address of a public website.");
  return host;
}

function parse(text: string): URL {
  try {
    return new URL(text);
  } catch {
    throw wrong("This address is not complete. Copy it from the address bar of your browser.");
  }
}

function website(text: string): string {
  const url = parse(text);
  publicHost(url);
  // `https://shop.example@evil.example` looks like the first name and opens the second.
  if (url.username || url.password) throw wrong("The address must not have a name or password in front of the website.");
  if (url.port) throw wrong("The address must not have a port number.");
  return url.href;
}

function whatsapp(text: string): string {
  const digits = text.replace(/[\s().+-]/g, "");
  // The longest number in the world has 15 digits, and no country code starts with 0.
  if (!/^[1-9]\d{7,14}$/.test(digits)) throw wrong("Write the WhatsApp number with its country code, for example +62 812 3456 7890.");
  return `https://wa.me/${digits}`;
}

function email(text: string): string {
  // No `?` or `%`, because those can add receivers and a text that the owner did not see.
  const parts = /^([a-z0-9._+-]{1,64})@([^@/?#:%]+)$/i.exec(text);
  if (!parts) throw wrong("Write one email address, for example sales@shop.example.");
  return `mailto:${parts[1]}@${publicHost(parse(`https://${parts[2]}/`))}`;
}

/**
 * Reads what an owner typed: an `https` address, a WhatsApp number with its country code, or an email address. The result
 * is the address that a buyer opens, and reading it again gives the same. Throws `VALIDATION_FAILED` for all else.
 */
export function readBuyLink(typed: string): string {
  const text = typed.trim();
  if (/[\p{Cc}\p{Cf}\\]/u.test(text)) throw wrong("The address has a character that does not belong in it.");
  if (/^\+[\d\s().-]+$/.test(text)) return whatsapp(text);
  if (/\s/.test(text)) throw wrong("The address must not have a space in it.");
  if (/^https:\/\//i.test(text)) return website(text);
  if (/^mailto:/i.test(text)) return email(text.slice("mailto:".length));
  if (/^[^/:]+@[^/:]+$/.test(text)) return email(text);
  throw wrong("Use an address that starts with https://, a WhatsApp number that starts with +, or an email address.");
}
