import { redirect } from "next/navigation";
import { searchPath, VOIS_CHAT_PATH } from "@/lib/seller-search";

export default async function FormerSearchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { q } = await searchParams;
  redirect(typeof q === "string" ? searchPath(q.slice(0, 300)) : VOIS_CHAT_PATH);
}
