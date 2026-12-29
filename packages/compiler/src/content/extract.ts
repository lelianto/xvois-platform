import * as cheerio from "cheerio";

export interface ExtractedForm {
  action: string;
  method: string;
  inputNames: string[];
  hasPasswordField: boolean;
}

export interface ExtractedLink {
  href: string;
  text: string;
}

export interface ExtractedPage {
  url: string;
  title: string;
  description: string;
  canonicalUrl: string;
  headings: string[];
  text: string;
  forms: ExtractedForm[];
  links: ExtractedLink[];
  /** Schema.org types found in JSON-LD blocks. */
  schemaTypes: string[];
  /** OpenAPI or other service descriptions declared by HTML link tags. */
  serviceDescUrls: string[];
}

const MAX_TEXT_LENGTH = 8000;
const MAX_STRUCTURED_FACTS = 20;
const PRICING_TYPES = new Set(["Product", "Service", "Offer", "AggregateOffer"]);

function resolveUrl(raw: string, base: string): string | undefined {
  try {
    return new URL(raw, base).toString();
  } catch {
    return undefined;
  }
}

function collectSchemaTypes(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectSchemaTypes(item, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  const type = record["@type"];
  if (typeof type === "string") out.add(type);
  if (Array.isArray(type)) {
    for (const item of type) if (typeof item === "string") out.add(item);
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "@type" || key === "@context") continue;
    collectSchemaTypes(value, out);
  }
}

function textValue(value: unknown): string | undefined {
  if (typeof value === "string") {
    const trimmed = value.replace(/\s+/g, " ").trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
}

function collectStructuredFacts(node: unknown, facts: string[]): void {
  if (facts.length >= MAX_STRUCTURED_FACTS) return;
  if (Array.isArray(node)) {
    for (const item of node) collectStructuredFacts(item, facts);
    return;
  }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  const rawTypes = Array.isArray(record["@type"])
    ? record["@type"].filter((item): item is string => typeof item === "string")
    : typeof record["@type"] === "string"
      ? [record["@type"]]
      : [];
  const pricingTypes = rawTypes.filter((type) => PRICING_TYPES.has(type));
  if (pricingTypes.length > 0) {
    const name = textValue(record.name ?? record.headline);
    const description = textValue(record.description);
    const price = textValue(record.price);
    const lowPrice = textValue(record.lowPrice);
    const highPrice = textValue(record.highPrice);
    const currency = textValue(record.priceCurrency);
    const parts: string[] = [pricingTypes.join("/")];
    if (name) parts.push(`"${name}"`);
    if (price) parts.push(`price ${price}${currency ? ` ${currency}` : ""}`);
    else if (lowPrice || highPrice) {
      parts.push(`price range ${lowPrice ?? "?"}-${highPrice ?? "?"}${currency ? ` ${currency}` : ""}`);
    }
    if (description) parts.push(description);
    if (name || price || lowPrice || highPrice) facts.push(parts.join(" ").slice(0, 300));
  }
  for (const key of ["@graph", "offers", "itemListElement", "mainEntity", "makesOffer", "itemOffered", "hasOfferCatalog"]) {
    if (key in record) collectStructuredFacts(record[key], facts);
  }
}

function extractJsonLd($: ReturnType<typeof cheerio.load>): { types: string[]; facts: string[] } {
  const types = new Set<string>();
  const facts: string[] = [];
  $('script[type="application/ld+json"]').each((_index, element) => {
    const raw = $(element).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      collectSchemaTypes(parsed, types);
      collectStructuredFacts(parsed, facts);
    } catch {
      // Broken structured data is ignored. It never stops extraction.
    }
  });
  return { types: [...types].sort(), facts };
}

/** Extracts structured content from untrusted HTML. The result is data only. */
export function extractPage(html: string, url: string): ExtractedPage {
  const $ = cheerio.load(html);
  const { types: schemaTypes, facts: structuredFacts } = extractJsonLd($);
  $("script, style, noscript, iframe, svg").remove();

  const title = $("title").first().text().trim();
  const description = $('meta[name="description"]').attr("content")?.trim() ?? "";
  const canonicalHref = $('link[rel="canonical"]').attr("href")?.trim() ?? "";
  const canonicalUrl = canonicalHref ? (resolveUrl(canonicalHref, url) ?? "") : "";

  const serviceDescUrls: string[] = [];
  $('link[rel="service-desc"]').each((_index, element) => {
    const href = $(element).attr("href")?.trim() ?? "";
    const resolved = href ? resolveUrl(href, url) : undefined;
    if (resolved && !serviceDescUrls.includes(resolved)) serviceDescUrls.push(resolved);
  });

  const headings: string[] = [];
  $("h1, h2, h3").each((_index, element) => {
    const text = $(element).text().replace(/\s+/g, " ").trim();
    if (text) headings.push(text);
  });
  const bodyText = $("body").text().replace(/\s+/g, " ").trim();
  const structuredText = structuredFacts.length > 0 ? `Structured facts: ${structuredFacts.join(" | ")}` : "";
  const text = (structuredText ? `${structuredText}\n${bodyText}` : bodyText).slice(0, MAX_TEXT_LENGTH);

  const forms: ExtractedForm[] = [];
  $("form").each((_index, element) => {
    const form = $(element);
    const inputNames: string[] = [];
    let hasPasswordField = false;
    form.find("input, select, textarea").each((_i, field) => {
      const name = $(field).attr("name");
      const type = ($(field).attr("type") ?? "").toLowerCase();
      if (type === "password") hasPasswordField = true;
      if (name) inputNames.push(name);
    });
    forms.push({
      action: form.attr("action") ?? "",
      method: (form.attr("method") ?? "get").toLowerCase(),
      inputNames,
      hasPasswordField,
    });
  });

  const links: ExtractedLink[] = [];
  $("a[href]").each((_index, element) => {
    const href = $(element).attr("href") ?? "";
    const text = $(element).text().replace(/\s+/g, " ").trim();
    if (href) links.push({ href, text });
  });

  return { url, title, description, canonicalUrl, headings, text, forms, links, schemaTypes, serviceDescUrls };
}
