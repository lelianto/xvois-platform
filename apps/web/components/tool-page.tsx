import type { ReactNode } from "react";
import { PageFrame } from "@/components/page-container";
import { TEXT_LINK } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface Crumb {
  label: string;
  href: string;
}

/** The pages above this one. The links are plain, because quote pages need a new document: see `quotePath`. */
export function Breadcrumb({ trail, here }: { trail: readonly Crumb[]; here: string }) {
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex flex-wrap items-center gap-x-2 text-note text-muted">
        {trail.map(({ label, href }) => (
          <li key={href} className="flex min-w-0 items-center gap-2">
            <a href={href} className={cn(TEXT_LINK, "inline-flex min-h-11 items-center break-words")}>
              {label}
            </a>
            <span aria-hidden="true">/</span>
          </li>
        ))}
        <li aria-current="page" className="min-w-0 break-words">
          {here}
        </li>
      </ol>
    </nav>
  );
}

/** A public page where people do one thing: read a price, get a quote, open a link. */
export function ToolPage(props: { title: string; lead: ReactNode; trail?: readonly Crumb[]; children?: ReactNode }) {
  const { title, trail = [] } = props;
  return (
    <PageFrame title={title} lead={props.lead} above={trail.length > 0 ? <Breadcrumb trail={trail} here={title} /> : undefined}>
      {props.children}
    </PageFrame>
  );
}
