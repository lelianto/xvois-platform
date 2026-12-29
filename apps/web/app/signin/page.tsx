import type { Metadata } from "next";
import { localPath } from "@/components/account/navigate";
import { SignIn } from "@/components/account/sign-in";
import { sharePage } from "@/lib/server/share";

export const generateMetadata = (): Promise<Metadata> =>
  sharePage("sign-in", {
    title: "Sign in",
    description: "Sign in to XVOIS with Google, an email code or a passkey. New accounts start here too.",
  });

export default async function SignInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { next, problem } = await searchParams;
  return <SignIn next={localPath(next)} problem={typeof problem === "string" ? problem : undefined} />;
}
