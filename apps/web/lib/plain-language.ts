export interface TextItem {
  title: string;
  detail: string;
}

export type ProviderStep = TextItem;

/** The home page text. The site's agent reads the same text from the page to answer questions about XVOIS. */
export const HOME_COPY = {
  promise: "Let AI agents get real prices from your website",
  detail:
    "XVOIS reads the public pages you already have and suggests prices for you to approve. Once you publish your agent, other AI agents can ask it for a signed quote they can check.",
} as const;

/** The home page text while deals are switched on. */
export const DEAL_HOME_COPY = {
  promise: "Turn price requests into deals",
  detail: "Publish an agent with prices you approve. Buyers can request discounts for terms such as more users or a year paid in advance.",
} as const;

/** Under the picture for links, in the Share menu. */
export const SHARE_NOTE = "It moves in Slack and Discord. Other apps show it as a still picture.";

/** From an address to a live agent, in the order that owners go through it. */
export const WEBSITE_STEPS: readonly TextItem[] = [
  { title: "Enter your website address", detail: "The first look needs no account, and nothing is published." },
  { title: "XVOIS reads your public pages", detail: "Only what every visitor can see, and only where your website allows it." },
  { title: "Review suggested prices", detail: "Each price XVOIS finds keeps its source. You can also enter a price yourself." },
  { title: "You approve what is right", detail: "Prove that the domain is yours, then choose what the agent may say." },
  { title: "Your agent is live", detail: "People and other agents can ask it. You can pause it at any time." },
];

/** How two agents come to a price that both trust. */
export const AGENTS_STEPS: readonly TextItem[] = [
  { title: "Find", detail: "The buyer’s agent looks up your domain." },
  { title: "Ask", detail: "It says what it needs, and how many." },
  { title: "Work out", detail: "Yours uses only prices you approved." },
  { title: "Sign", detail: "A signed quote is valid for up to 15 minutes. Missing costs are shown in the estimate." },
  { title: "Check", detail: "Change one number, and the signature no longer fits." },
];

/** Who can ask an agent today. */
export const ACCESS_WAYS: readonly TextItem[] = [
  { title: "People", detail: "They ask on the page of your agent, in their own words and without an account." },
  { title: "The XVOIS agent", detail: "It asks partner websites for their prices, after the visitor says yes." },
  { title: "Other AI agents", detail: "They ask over A2A, an open protocol. They need no account and no key." },
];
export const ACCESS_FACTS: readonly string[] = [
  "Answers only from what you approved",
  "Gives everyone the same listed price",
  "Shows the source of prices found on your website",
  "Signs a quote that anyone can check",
];

/** Made-up questions and answers. They only show which kinds of prices work. */
export const USE_CASES: ReadonlyArray<TextItem & { question: string; answer: string }> = [
  {
    title: "Software subscriptions",
    detail: "A price per user, per month or per year.",
    question: "What does the Team plan cost for 50 users?",
    answer: "$500 per month",
  },
  {
    title: "Services with a fixed price",
    detail: "A repair, a check, a lesson or a consultation.",
    question: "How much is a bike check?",
    answer: "$45, tax included",
  },
  {
    title: "Digital packages",
    detail: "A course, a template or a licence that is paid once.",
    question: "What does the icon set cost for a team?",
    answer: "$79, paid once",
  },
];

export const QUESTIONS: readonly TextItem[] = [
  {
    title: "Do I have to change my website?",
    detail: "Only once, to prove that the domain is yours: one line on a page, a DNS record or a file. Your pages stay as they are.",
  },
  {
    title: "What happens when I change a price?",
    detail: "After XVOIS detects a price change during a daily refresh, the agent waits for your approval before quoting it.",
  },
  {
    title: "What does the agent say when it does not know?",
    detail: "It says that it has no answer, and does not guess. Your results show how many questions stayed open.",
  },
  {
    title: "Which AI agents can ask it?",
    detail: "A2A 1.0 clients can find the JSON-RPC endpoint and supported requests in the seller’s Agent Card on XVOIS.",
  },
  {
    title: "Can I try it as a buyer?",
    detail: "Yes. Choose a seller under “Get a quote”, then ask a question or get a signed quote. You need no account.",
  },
  {
    title: "Can I stop my agent?",
    detail: "Yes. Pause or remove it from your dashboard at any time.",
  },
];

/** What a website owner wants to know before letting agents quote a price. */
export const HOME_FACTS: readonly TextItem[] = [
  {
    title: "You decide what is published",
    detail: "XVOIS reads public pages only. A price can be quoted after you approve it.",
  },
  {
    title: "Anyone can check a quote",
    detail:
      "Your browser uses a key from the seller’s site or one the seller authorized XVOIS to publish. Changes to the signed price fail verification.",
  },
  {
    title: "A quote is not a payment",
    detail: "No payment is taken on XVOIS. Agreeing to a quote records the price, and nothing is ordered.",
  },
];

/** What a seller wants to know before an agent may give discounts. */
export const DEAL_HOME_FACTS: readonly TextItem[] = [
  {
    title: "Asking again does not lower the price",
    detail: "The discount follows from the quantity and the way of paying. The same terms always give the same price.",
  },
  {
    title: "You decide on everything else",
    detail: "You set the largest discount. When a buyer asks for more, the request waits for your answer.",
  },
  {
    title: "Anyone can check the price",
    detail: "Every price is signed. If somebody changes it, the check fails.",
  },
  {
    title: "A deal is not a payment",
    detail: "No payment is taken on XVOIS. The buyer agrees to a price, and you arrange the order.",
  },
];

export const PROVIDER_STEPS: readonly ProviderStep[] = [
  {
    title: "Enter the site address",
    detail: "Paste the address of your service's main web page.",
  },
  {
    title: "We check your service",
    detail: "We read only the information that is already public.",
  },
  {
    title: "Your service is ready",
    detail: "See what is active and what needs your approval.",
  },
];

export function validateServiceUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Enter your service website address.";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "Enter a full address that starts with http:// or https://, for example https://example.com.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "The address must start with http:// or https://.";
  }
  if (!parsed.hostname) {
    return "The site address is incomplete. Check the domain name again.";
  }
  return null;
}

export function capabilityKindLabel(kind: string): string {
  switch (kind) {
    case "read_page":
      return "Reads information";
    case "api_read":
      return "Gets data";
    case "navigate":
      return "Opens a page";
    case "site_action":
      return "Site action";
    case "a2a_skill":
      return "Partner service";
    default:
      return "Service";
  }
}

export function riskLevelLabel(riskLevel: string): string {
  switch (riskLevel) {
    case "low":
      return "Low risk";
    case "high":
      return "Needs approval";
    default:
      return "Needs review";
  }
}

export function friendlyCompileError(code: string | undefined, _fallbackMessage?: string | undefined): string {
  switch (code) {
    case "STUDIO_UNAVAILABLE":
      return "The local checker is not running. Start it with `npm run xvois -- studio`, then try again.";
    case "COMPILE_BUSY":
      return "Another check is already running. Wait a moment, then try again.";
    case "INVALID_ARGUMENTS":
    case "INVALID_JSON":
      return "The site address is not valid. Check it and try again.";
    case "INVALID_URL":
    case "BLOCKED_URL":
      return "That address cannot be read. Use a public website address that can be reached.";
    case "BLOCKED_BY_ROBOTS":
      return "This site does not allow automated checks.";
    case "RATE_LIMITED":
      return "Too many attempts in a short time. Try again in a moment.";
    case "UNAUTHORIZED":
    case "FORBIDDEN_ORIGIN":
      return "Access to the checker was denied. Check the token under Advanced settings.";
    default:
      return "The check failed. Check the site address or try again in a moment.";
  }
}
