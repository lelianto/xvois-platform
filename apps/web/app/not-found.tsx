import type { Metadata } from "next";
import Link from "next/link";
import { Page } from "@/components/page-container";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: { absolute: "Page not found | XVOIS" } };

export default function NotFound() {
  return (
    <Page title="We could not find that page" lead="This address does not exist, or the page is not part of the public site.">
      <div className="mt-8 text-center">
        <Link href="/" className={buttonVariants()}>
          Go to the home page
        </Link>
      </div>
    </Page>
  );
}
