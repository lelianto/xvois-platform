// Checks the answers to real questions: once with the word search, and once with the model.
// Free, no key needed:  npx tsx scripts/eval-agent-answers.mts --words-only [folder]
// Paid, at most 0.50 dollars:  npx tsx --env-file=.env scripts/eval-agent-answers.mts [folder]
// The folder holds one compiled bundle per domain. Without it the public websites are read now, as for a new site.
// Do not change the search to fit a site with "heldOut": those show how it does on websites it was not made for.
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BudgetLedger, createProviderFromEnv } from "../packages/ai/src/index.js";
import { isDirectlyPriced } from "../packages/compiler/src/index.js";
import { createWebsiteReader } from "../packages/onboarding/src/index.js";
import {
  type ApprovedContent,
  answerFromSite,
  answerWithSelector,
  createExcerptSelector,
  loadBundleDirectory,
  type SiteAnswer,
} from "../packages/runtime/src/index.js";

interface Question {
  question: string;
  /** Whether the website answers it. */
  answered: boolean;
  /** Words that a right answer quotes. */
  quote?: string;
}
type Verdict = "right" | "wrong claim" | "missed" | "failed";
type Score = Record<Verdict, number>;

const args = process.argv.slice(2);
const wordsOnly = args.includes("--words-only");
const folder = args.find((arg) => !arg.startsWith("--"));

function createSelector() {
  const ledger = new BudgetLedger({
    monthlyBudgetUsd: 0.5,
    hardStopUsd: 0.5,
    disabled: false,
    ledgerPath: join(tmpdir(), `xvois-eval-${process.pid}.json`),
  });
  const provider = createProviderFromEnv({ ledger });
  if (!provider) throw new Error("No model key is set. Use --words-only to check the word search alone.");
  return { select: createExcerptSelector(provider), ledger };
}
const model = wordsOnly ? undefined : createSelector();

async function contentOf(domain: string): Promise<ApprovedContent> {
  if (folder) return loadBundleDirectory(join(folder, domain));
  const { offers, pages } = await createWebsiteReader().read(`https://${domain}/`);
  return { offers: offers.filter(isDirectlyPriced), pages };
}

/** A claim without the right quote is the worst result, because a buyer believes it. */
function judge({ answered, quote }: Question, answer: SiteAnswer): Verdict {
  if (answer.answered) return answered && (!quote || answer.text.includes(quote)) ? "right" : "wrong claim";
  return answered ? "missed" : "right";
}

const newScore = (): Score => ({ right: 0, "wrong claim": 0, missed: 0, failed: 0 });
const scores = { tuned: { words: newScore(), model: newScore() }, "held out": { words: newScore(), model: newScore() } };
const sites = JSON.parse(await readFile("fixtures/agent-questions.json", "utf8")) as Record<
  string,
  { name: string; heldOut?: boolean; questions: Question[] }
>;

await Promise.all(
  Object.entries(sites).map(async ([domain, { name, heldOut, questions }]) => {
    const score = scores[heldOut ? "held out" : "tuned"];
    const content = await contentOf(domain).catch((error: unknown) => {
      console.log(`\n[${domain}] could not be read, so its ${questions.length} questions are not counted: ${String(error)}`);
    });
    if (!content) return;
    if (content.pages.length === 0) {
      console.log(`\n[${domain}] has no pages in its bundle, so its ${questions.length} questions are not counted.`);
      return;
    }
    await Promise.all(
      questions.map(async (item) => {
        const plain = answerFromSite(item.question, content, name);
        const words = judge(item, plain);
        score.words[words] += 1;
        if (!model) {
          if (words !== "right") console.log(`\n[${domain}] ${item.question}\n  words: ${words}\n${plain.text}`);
          return;
        }
        const started = Date.now();
        let verdict: Verdict = "failed";
        let text = "";
        try {
          const answer = await answerWithSelector(item.question, content, name, model.select);
          verdict = judge(item, answer);
          text = answer.text;
        } catch (error) {
          text = String(error);
        }
        score.model[verdict] += 1;
        console.log(`\n[${domain}] ${item.question}\n  words: ${words}, model: ${verdict}, ${Date.now() - started} ms\n${text}`);
      }),
    );
  }),
);

console.log("");
for (const [part, results] of Object.entries(scores)) {
  for (const [way, score] of Object.entries(results)) {
    if (way === "model" && !model) continue;
    const total = Object.values(score).reduce((sum, count) => sum + count, 0);
    const failed = score.failed > 0 ? `, failed ${score.failed}` : "";
    console.log(`${part}, ${way}: right ${score.right} of ${total}, wrong claims ${score["wrong claim"]}, missed ${score.missed}${failed}`);
  }
}
if (model) console.log(`Cost: $${model.ledger.spentThisMonth().toFixed(5)}.`);
