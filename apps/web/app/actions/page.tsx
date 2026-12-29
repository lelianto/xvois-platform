import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionConsole } from "@/components/action-console";
import { localToolsEnabled } from "@/lib/local-tools";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("tools", {
    title: "Approvals",
    description: "Approve or deny what agents ask your site to do.",
  });

export default function ActionsPage() {
  if (!localToolsEnabled()) notFound();
  return <ActionConsole />;
}
