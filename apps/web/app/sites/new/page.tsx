import type { Metadata } from "next";
import { NewSite } from "@/components/sites/new-site";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("new-site", {
    title: "Make an agent from your website",
    description: "Enter the address of your website and see the agent that XVOIS would make from it. You need no account to look.",
  });

export default async function NewSitePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { preview } = await searchParams;
  return <NewSite previewId={typeof preview === "string" && preview ? preview : undefined} />;
}
