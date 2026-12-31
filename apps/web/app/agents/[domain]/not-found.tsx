"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ToolPage } from "@/components/tool-page";
import { buttonVariants } from "@/components/ui/button";
import { searchPath, siteAddress, VOIS_CHAT_PATH } from "@/lib/seller-search";

/** An address of an agent that is not here. The website itself can still exist, so this leads on to it. */
export default function NoAgent() {
  const { domain } = useParams<{ domain: string }>();
  let host = "";
  try {
    const address = siteAddress(decodeURIComponent(domain));
    if (address) host = new URL(address).hostname;
  } catch {
    // Not a name that a website can have.
  }
  return (
    <ToolPage
      title="There is no agent here yet"
      lead={
        host
          ? `XVOIS has no agent for ${host}. You can still see the public prices of that website.`
          : "This is not the address of an agent."
      }
    >
      <div className="mt-8 text-center">
        <Link href={host ? searchPath(host) : VOIS_CHAT_PATH} className={buttonVariants()}>
          {host ? "See the website" : "Find a seller"}
        </Link>
      </div>
    </ToolPage>
  );
}
