import type { Metadata } from "next";
import { NewSite } from "@/components/sites/new-site";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("new-site", {
    title: "Make an agent from your website",
    description: "Preview what an agent could read from your public website. Verify your domain and approve the offers before publishing.",
  });

export default async function NewSitePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { preview } = await searchParams;
  return <NewSite previewId={typeof preview === "string" && preview ? preview : undefined} />;
}
