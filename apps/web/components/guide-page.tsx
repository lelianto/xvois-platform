import type { ReactNode } from "react";
import { PageContainer, PageMain, PageTitle } from "@/components/page-container";
import { TEXT_LINK } from "@/components/ui/button";

type GuideLink = readonly [id: string, label: string];

export function GuidePage({
  title,
  lead,
  back,
  contents,
  summary,
  summaryTitle = "Quick start",
  children,
}: {
  title: string;
  lead: string;
  back?: { href: string; label: string };
  contents: readonly GuideLink[];
  summary: ReactNode;
  summaryTitle?: string;
  children: ReactNode;
}) {
  return (
    <PageMain>
      <PageContainer className="pt-8 pb-16 sm:pt-12 sm:pb-24">
        <header className="max-w-measure">
          {back && (
            <a href={back.href} className={`mb-3 inline-flex min-h-11 items-center text-note ${TEXT_LINK}`}>
              {back.label}
            </a>
          )}
          <PageTitle className="text-balance">{title}</PageTitle>
          <p className="mt-4 text-lead text-muted">{lead}</p>
        </header>
        <div className="mt-8 grid min-w-0 gap-6 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-x-12">
          <section
            aria-labelledby="quick-start"
            className="min-w-0 max-w-measure rounded-panel bg-stage p-4 sm:p-6 lg:col-start-2 lg:row-start-1"
          >
            <h2 id="quick-start" className="scroll-mt-24 text-heading">
              {summaryTitle}
            </h2>
            <div className="mt-3 space-y-4">{summary}</div>
          </section>
          <nav
            aria-label="On this page"
            className="rounded-panel border p-4 lg:sticky lg:top-24 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:self-start"
          >
            <p className="font-semibold">On this page</p>
            <ul className="mt-2 grid grid-cols-2 gap-x-4 lg:grid-cols-1">
              <li>
                <a href="#quick-start" className={`inline-flex min-h-11 items-center text-note ${TEXT_LINK}`}>
                  {summaryTitle}
                </a>
              </li>
              {contents.map(([id, label]) => (
                <li key={id}>
                  <a href={`#${id}`} className={`inline-flex min-h-11 items-center text-note ${TEXT_LINK}`}>
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
          <div className="min-w-0 max-w-measure [overflow-wrap:anywhere] lg:col-start-2 lg:row-start-2">{children}</div>
        </div>
      </PageContainer>
    </PageMain>
  );
}

export function GuideSection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="mt-8 border-t pt-6 sm:mt-12 sm:pt-8">
      <h2 id={id} className="scroll-mt-24 text-heading">
        {title}
      </h2>
      {description && <p className="mt-2 text-muted">{description}</p>}
      <div className="mt-4 min-w-0">{children}</div>
    </section>
  );
}
