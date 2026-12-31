export interface NavItem {
  href: string;
  label: string;
  /** Opened as a new document: a page with its own security policy (see `quotePath`), or a file. */
  fullLoad?: true;
}

const SELLER_DIRECTORY: NavItem = { href: "/agents", label: "Seller directory", fullLoad: true };
export const SUPPORT_EMAIL = "support@xvois.com";
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;

/** Links in the top bar for everybody, named after what you do there. */
export const HEADER_NAV: readonly NavItem[] = [SELLER_DIRECTORY];

/** The end of the top bar: the way in for visitors, the way back for people who are signed in. */
export const START_NAV: NavItem = { href: "/sites/new", label: "Create a Seller Agent" };
export const SIGN_IN_NAV: NavItem = { href: "/signin", label: "Sign in" };
export const MEMBER_NAV: NavItem = { href: "/sites", label: "Your Seller Agents" };
export const ACCOUNT_NAV: NavItem = { href: "/account", label: "Account" };
export const SELLER_SETUP: NavItem = { href: "/developers/seller-setup", label: "Full seller setup" };
export const BUYER_SETUP: NavItem = { href: "/developers/buyer-setup", label: "Full buyer setup" };
export const UCP_GUIDE: NavItem = { href: "/developers/ucp", label: "UCP checkout guide" };

/** Links at the bottom of every public page. It also repeats the main links of the bar, for people who read to the end. */
export const FOOTER_NAV: ReadonlyArray<{ title: string; items: readonly NavItem[] }> = [
  {
    title: "Product",
    items: [
      START_NAV,
      SELLER_DIRECTORY,
      MEMBER_NAV,
      { href: "/provider", label: "Set up a site" },
      { href: "/actions", label: "Approvals" },
    ],
  },
  {
    title: "For buyers",
    items: [BUYER_SETUP, { href: "/developers", label: "Buyer Agent API reference" }, { href: "/developers#files", label: "Agent files" }],
  },
  {
    title: "For sellers",
    items: [SELLER_SETUP, UCP_GUIDE],
  },
  {
    title: "Support",
    items: [
      { href: "/#questions", label: "Questions" },
      { href: "/privacy", label: "Privacy" },
      { href: SUPPORT_MAILTO, label: "Contact", fullLoad: true },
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

export function hasMobileBuyerNavigation(pathname: string | null): boolean {
  return pathname === "/" || pathname === "/agents" || /^\/agents\/[^/]+$/.test(pathname ?? "");
}
