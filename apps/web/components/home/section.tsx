import type { ReactNode } from "react";
import { PageContainer, Split } from "@/components/page-container";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/** A part of the home page. With `band` it has a quiet background from edge to edge. No other page uses bands. */
export function HomeSection(props: {
  /** Where links to this part lead. The title gets `<id>-title`. */
  id: string;
  title: string;
  /** One sentence, or paragraphs next to the content in a `split`. */
  lead?: ReactNode;
  /** Stands above the title, for a part that is not live yet. */
  badge?: string;
  band?: boolean;
  centered?: boolean;
  /** The title on the left and the content on the right, from 1024. */
  split?: boolean;
  children?: ReactNode;
}) {
  const { id, title, lead, badge, band = false, centered = false, split = false } = props;
  const titleId = `${id}-title`;
  const Lead = typeof lead === "string" ? "p" : "div";
  const Frame = split ? Split : "div";
  return (
    <section id={id} aria-labelledby={titleId} className={band ? "my-8 bg-canvas py-16 sm:my-12 sm:py-24" : "py-8 sm:py-12"}>
      <PageContainer>
        <Frame>
          <div className={cn(centered && "flex flex-col items-center text-center")}>
            {badge ? <Badge className="mb-4">{badge}</Badge> : null}
            <h2 id={titleId} className="display max-w-bar text-title">
              {title}
            </h2>
            {lead ? <Lead className={cn("mt-4 max-w-measure text-muted", !split && "text-lead")}>{lead}</Lead> : null}
          </div>
          {split ? <div className="min-w-0">{props.children}</div> : props.children}
        </Frame>
      </PageContainer>
    </section>
  );
}

/**
 * Text with a made-up price. Programs, also the reader of XVOIS, take a short text with a currency and a number for an offer.
 * Here the sign stands apart from every number, so nobody quotes an example. People see and hear no difference.
 */
export function ExampleText({ children }: { children: string }) {
  const [start, ...rest] = children.split(/(?=\$\d)|(?<=\$)(?=\d)/);
  return (
    <>
      {start}
      {rest.map((piece, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one text never change their order.
        <span key={index}>{piece}</span>
      ))}
    </>
  );
}
