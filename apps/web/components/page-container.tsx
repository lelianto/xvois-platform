import type * as React from "react";
import type { ReactNode, RefObject } from "react";
import { cn } from "@/lib/utils";

/** The one horizontal frame of the site. The header, every page and the footer sit in it, so their edges line up. */
export function PageContainer({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="page-container" className={cn("mx-auto w-full max-w-page px-4 sm:px-8", className)} {...props} />;
}

export function PageMain(props: React.ComponentProps<"main">) {
  return <main id="main" {...props} />;
}

export function PageTitle({ className, compact, ...props }: React.ComponentProps<"h1"> & { compact?: boolean }) {
  return <h1 className={cn(compact ? "font-semibold" : "display text-title", className)} {...props} />;
}

/**
 * A public page: its title, one sentence on what it is for, then its content. Use it through `FlowPage` for a task with an
 * order, `ToolPage` for a page where people do one thing, and `Page` for the rest. Pages for owners use `AppShell`.
 */
export function PageFrame(props: {
  title: string;
  lead: ReactNode;
  /** The steps, or the pages above this one. */
  above?: ReactNode;
  /** For a page that moves the focus to its title after a change. */
  heading?: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  const { above, heading } = props;
  return (
    <PageMain>
      <PageContainer className={cn("pb-16 sm:pb-24", above ? "pt-4 sm:pt-8" : "pt-12 sm:pt-16")}>
        {above ? <div className="mb-8">{above}</div> : null}
        <PageTitle ref={heading} tabIndex={heading ? -1 : undefined} className="text-center outline-none">
          {props.title}
        </PageTitle>
        <p className="mx-auto mt-4 max-w-measure text-center text-lead text-balance text-muted">{props.lead}</p>
        {props.children}
      </PageContainer>
    </PageMain>
  );
}

export function Page(props: { title: string; lead: ReactNode; children?: ReactNode }) {
  return <PageFrame {...props} />;
}

/** Four columns and eight columns. The only column layout for page content. */
export function Split({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-12", className)} {...props} />;
}

/** A part of a page: what it is on the left, its content on the right. */
export function Section(props: {
  id: string;
  title: string;
  description?: ReactNode;
  className?: string;
  stacked?: boolean;
  children: ReactNode;
}) {
  const Layout = props.stacked ? "div" : Split;
  return (
    <section aria-labelledby={props.id} className={cn("mt-16 sm:mt-24", props.className)}>
      <Layout>
        <div>
          <h2 id={props.id} className="text-heading">
            {props.title}
          </h2>
          {props.description ? <div className="mt-2 max-w-measure text-muted">{props.description}</div> : null}
        </div>
        <div className="min-w-0">{props.children}</div>
      </Layout>
    </section>
  );
}

/** The one pale area of a page. It holds the thing the page is about: an example, a quote, a result. */
export function Stage({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("rounded-panel bg-stage p-4 sm:rounded-stage sm:p-8", className)} {...props} />;
}
