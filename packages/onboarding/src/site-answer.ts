import { answerFromSite, answerWithSelector, type ApprovedContent, type ExcerptSelector, type SiteAnswer } from "@xvois/runtime";
import type { BuyLinks } from "./buy-links.js";
import type { ComparisonPack } from "./contract.js";

/** Approved content, with what the owner said next to what the website says. */
export interface ApprovedSite extends ApprovedContent {
  comparison?: Record<string, ComparisonPack>;
  /** Statements that are not on the website. */
  facts?: string[];
  /** What the owner added to a price, by the id of the price. */
  ownerNotes?: Record<string, string>;
  /** Where a buyer goes on. Left out when the owner gave no address, or when it may not be used now. */
  buyLinks?: BuyLinks;
}

/** Marks a statement among the pages. No website has such an address. */
const OWNER = "xvois-owner:";
const OWNER_LINE = new RegExp(`^(.*) \\(${OWNER}\\d+\\)$`);
const EMPTY: ApprovedContent = { offers: [], pages: [] };

export const hasContent = ({ offers, pages, facts = [] }: ApprovedSite): boolean => offers.length + pages.length + facts.length > 0;

/** Answers with quotes only. What the owner added is searched together with the website, but is always named as the owner's. */
export async function answerQuestion(
  question: string,
  approved: ApprovedSite,
  name: string,
  select?: ExcerptSelector,
): Promise<SiteAnswer> {
  const { offers, facts = [], ownerNotes = {} } = approved;
  const at = new Date(0).toISOString();
  const pages = [
    ...approved.pages,
    ...facts.map((text, index) => ({ url: `${OWNER}${index}`, title: "", text, observedAt: at, stated: true })),
  ];
  const answer = select
    ? await answerWithSelector(question, { offers, pages }, name, select)
    : answerFromSite(question, { offers, pages }, name);
  if (facts.length === 0 && Object.keys(ownerNotes).length === 0) return answer;

  // An answer is one line of introduction, then one line for each price, then one for each quote.
  const [intro = "", ...lines] = answer.text.split("\n");
  const website: string[] = [];
  const owner: string[] = [];
  const sources = new Set<string>();
  lines.forEach((line, index) => {
    const offer = offers.find(({ id }) => id === answer.offerIds[index]);
    const said = OWNER_LINE.exec(line)?.[1];
    if (offer?.source.adapter === "owner") owner.push(line);
    else if (offer) {
      const note = ownerNotes[offer.id];
      website.push(note ? `${line} [according to the owner: ${note}]` : line);
      sources.add(offer.source.url);
    } else if (said !== undefined) owner.push(said);
    else {
      website.push(line);
      const page = approved.pages.find(({ url }) => line.endsWith(` (${url})`));
      if (page) sources.add(page.url);
    }
  });
  if (owner.length === 0) return { ...answer, text: [intro, ...website].join("\n"), sources: [...sources] };

  // Without content the search says that nothing is approved, in the language of the question.
  const bahasa = answerFromSite(question, EMPTY, name).text.includes("belum menyetujui");
  const from = bahasa ? `Menurut pemilik ${name}:` : `According to the owner of ${name}:`;
  const closest = bahasa
    ? `${name} tidak punya jawaban yang jelas untuk ini. Yang paling dekat, menurut pemiliknya:`
    : `${name} has no clear answer to this. The closest, according to its owner:`;
  const text = website.length > 0 ? [intro, ...website, from, ...owner] : [answer.answered ? from : closest, ...owner];
  return { ...answer, text: text.join("\n"), sources: [...sources] };
}
