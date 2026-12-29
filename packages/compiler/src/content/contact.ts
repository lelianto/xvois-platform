import * as cheerio from "cheerio";
import { walkJsonLd } from "../offers/extract.js";

/** Email addresses that the structured data of a page names for sales. The texts are untrusted and not checked. */
export function readSalesEmails(html: string): string[] {
  const $ = cheerio.load(html);
  const emails = new Set<string>();
  $('script[type="application/ld+json"]').each((_index, element) => {
    let data: unknown;
    try {
      data = JSON.parse($(element).text());
    } catch {
      // Broken structured data is ignored, as everywhere else.
      return;
    }
    walkJsonLd(data, ({ contactType, email }) => {
      if (typeof contactType === "string" && /\bsales\b/i.test(contactType) && typeof email === "string") emails.add(email.trim());
    });
  });
  return [...emails];
}
