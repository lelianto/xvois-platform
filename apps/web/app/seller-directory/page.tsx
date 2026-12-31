import type { Metadata } from "next";
import { ToolPage } from "@/components/tool-page";
import { Badge } from "@/components/ui/badge";
import { LINE_LINK } from "@/components/ui/button";
import { agentPath } from "@/lib/quote-path";
import { canQuote } from "@/lib/server/quote-desk";
import { getSellers } from "@/lib/server/sellers";
import { sharePage } from "@/lib/server/share";
import { plainText } from "@/lib/sites-client";

const DESCRIPTION =
  "Browse sellers with a published agent on XVOIS. Open a seller to ask questions, see approved offers, or request a signed quote where available.";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("directory", { title: "Seller directory", description: DESCRIPTION, path: "/agents" });

export default async function SellerDirectory() {
  const sellers = (await getSellers().live()).toSorted((a, b) => a.name.localeCompare(b.name, "en") || a.domain.localeCompare(b.domain));
  return (
    <ToolPage title="Seller directory" lead={DESCRIPTION}>
      {sellers.length > 0 ? (
        <ul className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {sellers.map((seller) => {
            const { offers, buyLinks } = seller.approved();
            return (
              <li key={seller.domain} className="flex min-w-0 flex-col gap-4 rounded-panel border bg-surface p-6">
                <div>
                  <h2 className="text-heading break-words">
                    <a href={agentPath(seller.domain)} className={LINE_LINK}>
                      {plainText(seller.name) || seller.domain}
                    </a>
                  </h2>
                  <p className="text-note break-all text-muted">{seller.domain}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge>
                    {offers.length} {offers.length === 1 ? "offer" : "offers"}
                  </Badge>
                  {canQuote(seller) && offers.some(({ price }) => price.priceType === "fixed") ? <Badge>Signed quotes</Badge> : null}
                  {buyLinks?.general || Object.keys(buyLinks?.offers ?? {}).length ? <Badge>Seller links available</Badge> : null}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="py-8 text-muted">
          There are no published sellers in the directory yet. In Vois, you can still search by need or enter a seller’s website.
        </p>
      )}
      <p className="mt-8 text-note text-muted">
        <a className="underline" href="/vois">
          Search with a budget
        </a>
      </p>
    </ToolPage>
  );
}
