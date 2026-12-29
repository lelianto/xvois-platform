import type { Metadata } from "next";
import { Consent } from "@/components/account/consent";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("connect", {
    title: "Connect an assistant",
    description: "Decide what an AI assistant may do for you.",
    robots: { index: false },
  });

export default function AuthorizePage() {
  return <Consent />;
}
