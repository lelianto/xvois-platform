import { ArrowLeft, Check } from "lucide-react";
import Link from "next/link";
import type { ReactNode, RefObject } from "react";
import { PageFrame } from "@/components/page-container";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** From an address to a live agent. The same four steps on every page of the way, also when the person signs in. */
export const AGENT_STEPS = ["Your website", "Preview", "Prove the domain", "Approve and go live"] as const;
export type AgentStep = 0 | 1 | 2 | 3;

/** Where the person is. A phone has no room for four names, so it names the current one. */
export function StepBar({ current }: { current: AgentStep }) {
  return (
    <div className="mx-auto max-w-bar">
      <ol aria-label="Steps" className="flex gap-2">
        {AGENT_STEPS.map((step, index) => (
          <li
            key={step}
            aria-current={index === current ? "step" : undefined}
            className={cn("min-w-0 flex-1 text-note", index === current ? "font-medium" : "text-muted")}
          >
            <span aria-hidden="true" className={cn("block h-1 rounded-full", index <= current ? "bg-ink" : "bg-line")} />
            <span className="mt-2 flex items-start gap-1 max-sm:sr-only">
              {index < current ? (
                <Check className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              ) : (
                <span aria-hidden="true">{index + 1}.</span>
              )}
              {step}
              {index < current ? <span className="sr-only">, done</span> : null}
            </span>
          </li>
        ))}
      </ol>
      <p aria-hidden="true" className="mt-2 text-note font-medium sm:hidden">
        Step {current + 1} of {AGENT_STEPS.length}: {AGENT_STEPS[current]}
      </p>
    </div>
  );
}

/** One task at a time, with the way that leads to it and the way back. */
export function FlowPage(props: {
  /** The step on the way to a live agent. Other tasks, such as connecting an assistant, have no steps. */
  step?: AgentStep;
  back?: { label: string; href: string; onClick?: () => void };
  /** What the task is about, for example the website and its state. */
  about?: ReactNode;
  title: string;
  lead: ReactNode;
  heading?: RefObject<HTMLHeadingElement | null>;
  children?: ReactNode;
}) {
  const { step, back, about } = props;
  return (
    <PageFrame
      title={props.title}
      lead={props.lead}
      heading={props.heading}
      above={
        step === undefined && !back && !about ? undefined : (
          <>
            {step === undefined ? null : <StepBar current={step} />}
            {back ? (
              <div className="mx-auto mt-4 max-w-bar">
                <Link
                  href={back.href}
                  onClick={back.onClick}
                  className={buttonVariants({ variant: "ghost", size: "sm", className: "-ml-4" })}
                >
                  <ArrowLeft className="size-4" aria-hidden="true" />
                  {back.label}
                </Link>
              </div>
            ) : null}
            {about ? <div className="mt-8 flex flex-wrap items-center justify-center gap-x-3 gap-y-1">{about}</div> : null}
          </>
        )
      }
    >
      {props.children}
    </PageFrame>
  );
}
