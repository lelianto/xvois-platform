import type { Metadata } from "next";
import { DealDemo } from "@/components/deals/deal-demo";
import { ToolPage } from "@/components/tool-page";
import { demoTermsOf } from "@/lib/demo-deal";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("demo-deal", {
    title: "Try a deal",
    description: "Play the buyer and the seller of an example deal. No account, no contact, and nothing is sent.",
    path: "/demo/deal",
  });

export default async function DealDemoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = await searchParams;
  const terms = demoTermsOf({ get: (name) => (typeof query[name] === "string" ? query[name] : null) });
  return (
    <ToolPage
      title="Try a deal, from both sides"
      lead="An example seller with the rules of real deals. Everything happens in your browser: nothing is sent or stored."
    >
      <DealDemo start={terms} />
    </ToolPage>
  );
}
