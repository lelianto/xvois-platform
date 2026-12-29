import type { Metadata } from "next";
import { SellerSearch } from "@/components/seller-search";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("search", {
    title: "Find a seller",
    description:
      "Say what you need or enter the address of a website. See which sellers have an agent, and the public prices of other websites.",
  });

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { q } = await searchParams;
  return <SellerSearch initial={typeof q === "string" ? q.slice(0, 300) : ""} />;
}
