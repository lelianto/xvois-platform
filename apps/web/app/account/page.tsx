import type { Metadata } from "next";
import { AccountPage } from "@/components/account/account-page";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("account", {
    title: "Account",
    description: "Your devices, your passkeys, and the agents that may act for you.",
  });

export default function Account() {
  return <AccountPage />;
}
