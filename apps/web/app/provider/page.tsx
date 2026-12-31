import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { XvoisStudio } from "@/components/xvois-studio";
import { localToolsEnabled } from "@/lib/local-tools";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("tools", {
    title: "Set up a site",
    description: "Check the public pages of a website and review which agent capabilities can be used or still need approval.",
  });

export default function ProviderPage() {
  if (!localToolsEnabled()) notFound();
  return <XvoisStudio />;
}
