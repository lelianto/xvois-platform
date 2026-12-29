import * as cheerio from "cheerio";

const MAX_READABLE_LENGTH = 20_000;
const BLOCKS =
  "address, article, aside, blockquote, br, dd, div, dt, fieldset, figcaption, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, main, ol, p, pre, section, table, td, th, tr, ul, a, button";

/**
 * The visible words of a page, one block per line, so a line can be quoted on its own. A heading starts with "# ",
 * so a quote can name the section it comes from. A lone "#" ends that section. Untrusted data only.
 */
export function readableText(html: string): string {
  const $ = cheerio.load(html);
  $("script, style, noscript, iframe, svg, template, nav, [aria-hidden='true']").remove();
  // React streams late content in hidden blocks named "S:<n>" and shows them in the browser, so those are real text.
  $("[hidden]").not("[id^='S:']").remove();
  $("h1, h2, h3, h4, h5, h6").each((_index, element) => {
    const text = $(element).text().replace(/\s+/g, " ").trim();
    $(element).text(text ? `# ${text}` : "");
  });
  // Text after a card or a section does not belong to its heading.
  $("article, section, li, aside, header, main").each((_index, element) => {
    if ($(element).find("h1, h2, h3, h4, h5, h6").length > 0) $(element).append("<p>#</p>");
  });
  $("footer").prepend("<p>#</p>");
  $(BLOCKS).each((_index, element) => {
    $(element).before("\n").after("\n");
  });
  const lines = $("body")
    .text()
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line, index, all) => line !== "" && line !== all[index - 1]);
  return lines.join("\n").slice(0, MAX_READABLE_LENGTH);
}
