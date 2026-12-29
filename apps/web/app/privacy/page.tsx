import type { Metadata } from "next";
import { PrivacyPage } from "@/components/privacy-page";
import { dealsOn } from "@/lib/server/deals";
import { sharePage } from "@/lib/server/share";

export const runtime = "nodejs";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("privacy", {
    title: "Privacy",
    description: "What XVOIS keeps about you, why, for how long, and which companies help to run it.",
    path: "/privacy",
  });

export default function Privacy() {
  return <PrivacyPage deals={dealsOn()} />;
}
