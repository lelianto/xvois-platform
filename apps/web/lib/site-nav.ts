export interface NavItem {
  href: string;
  label: string;
  /** A tool on the owner's computer. The bar leaves it out below 1024 and after scrolling, where it has no room for it. */
  wide?: true;
  /** Opened as a new document: a page with its own security policy (see `quotePath`), or a file. */
  fullLoad?: true;
}

const GET_QUOTE: NavItem = { href: "/quote-desk", label: "Get a quote", fullLoad: true };

const FIND_SELLER: NavItem = { href: "/search", label: "Find a seller", fullLoad: true };

/** Links in the top bar for everybody, named after what you do there. */
export const HEADER_NAV: readonly NavItem[] = [
  { href: "/#how-it-works", label: "How it works" },
  FIND_SELLER,
  GET_QUOTE,
  { href: "/provider", label: "Set up a site", wide: true },
  { href: "/actions", label: "Approvals", wide: true },
];

/** The end of the top bar: the way in for visitors, the way back for people who are signed in. */
export const START_NAV: NavItem = { href: "/sites/new", label: "Make your agent" };
export const SIGN_IN_NAV: NavItem = { href: "/signin", label: "Sign in" };
export const MEMBER_NAV: NavItem = { href: "/sites", label: "Your agents" };
export const ACCOUNT_NAV: NavItem = { href: "/account", label: "Account" };

/** Links at the bottom of every public page. It also repeats the main links of the bar, for people who read to the end. */
export const FOOTER_NAV: ReadonlyArray<{ title: string; items: readonly NavItem[] }> = [
  { title: "Product", items: [START_NAV, FIND_SELLER, GET_QUOTE, { href: "/demo/deal", label: "Try an example deal" }, MEMBER_NAV] },
  {
    title: "For developers",
    items: [
      { href: "/developers", label: "Connect an AI agent" },
      { href: "/agents", label: "Agent directory", fullLoad: true },
      { href: "/agent-manifest.json", label: "Agent files", fullLoad: true },
    ],
  },
  {
    title: "Support",
    items: [
      { href: "/#questions", label: "Questions" },
      { href: "/privacy", label: "Privacy" },
      { href: "mailto:support@xvois.com", label: "Contact", fullLoad: true },
      { href: "/.well-known/security.txt", label: "Report a security issue", fullLoad: true },
    ],
  },
];

/** Leaves out pages that are switched off. */
export function visibleNav(items: readonly NavItem[], hidden: readonly string[] = []): readonly NavItem[] {
  return items.filter((item) => !hidden.includes(item.href));
}

export function isCurrentPath(pathname: string | null, href: string): boolean {
  return pathname === href || Boolean(pathname?.startsWith(`${href}/`));
}
