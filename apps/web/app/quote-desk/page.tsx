import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ToolPage } from "@/components/tool-page";
import { buttonVariants } from "@/components/ui/button";
import { agentPath, quotePath } from "@/lib/quote-path";
import { type QuoteSeller, quoteSellers } from "@/lib/server/quote-desk";
import { logError } from "@/lib/server/log";
import { getSellers } from "@/lib/server/sellers";
import { plainText } from "@/lib/sites-client";
import { sharePage } from "@/lib/server/share";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("quote-desk", {
    title: "Get a signed quote",
    description: "Choose a seller, get a signed quote for an offer and check the signature in your browser.",
    path: "/quote-desk",
  });

export default async function QuoteDeskPage() {
  let sellers: QuoteSeller[] = [];
  try {
    sellers = await quoteSellers(getSellers());
  } catch (error) {
    logError("sellers could not be read", error);
  }
  const [only] = sellers;
  if (only && sellers.length === 1) redirect(quotePath(only.domain));

  return (
    <ToolPage title="Get a signed quote" lead="Choose a seller to see its offers and verify a signed price.">
      <div className="mx-auto mt-8 max-w-bar sm:mt-12">
        {sellers.length === 0 ? (
          <p className="text-center text-muted">No seller has a current price. Come back later.</p>
        ) : (
          <ul className="space-y-2">
            {sellers.map(({ domain, name }) => (
              <li
                key={domain}
                className="flex flex-col gap-2 rounded-control bg-surface px-4 py-3 shadow-panel sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{plainText(name)}</p>
                  <p className="break-words text-muted">{domain}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a
                    href={agentPath(domain)}
                    aria-label={`Ask a question: ${plainText(name)}`}
                    className={buttonVariants({ variant: "ghost", size: "sm" })}
                  >
                    Ask a question
                  </a>
                  {/* Not a Link: see quotePath. */}
                  <a
                    href={quotePath(domain)}
                    aria-label={`See the prices: ${plainText(name)}`}
                    className={buttonVariants({ variant: "secondary", size: "sm" })}
                  >
                    See the prices
                  </a>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ToolPage>
  );
}
