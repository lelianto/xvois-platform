import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { XvoisStudio } from "@/components/xvois-studio";
import { localToolsEnabled } from "@/lib/local-tools";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("tools", {
    title: "Set up a site",
    description: "Check a website and see which services AI agents can use.",
  });

export default function ProviderPage() {
  if (!localToolsEnabled()) notFound();
  return <XvoisStudio />;
}
