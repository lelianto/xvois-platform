import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionConsole } from "@/components/action-console";
import { localToolsEnabled } from "@/lib/local-tools";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("tools", {
    title: "Approvals",
    description: "Review pending agent requests, decide which actions may proceed, and check their execution receipts.",
  });

export default function ActionsPage() {
  if (!localToolsEnabled()) notFound();
  return <ActionConsole />;
}
