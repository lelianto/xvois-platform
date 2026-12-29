import { ChevronDown, CircleHelp, ShieldCheck } from "lucide-react";
import { ExampleText } from "@/components/home/section";
import { QUESTIONS, type TextItem, USE_CASES } from "@/lib/plain-language";
import { cn } from "@/lib/utils";

const BEFORE_AFTER = [
  {
    title: "An agent that reads the page",
    answer: "“It is probably about $10 a month.”",
    points: ["For one user, or for the whole team?", "Is the price still right today?", "Nobody can check where it came from."],
  },
  {
    title: "An agent that asks your agent",
    answer: "“It is $500 a month for 50 users.”",
    points: ["The seller approved the price.", "It names the page it came from.", "The signature shows that nobody changed it."],
  },
] as const;

/** The same question with and without an agent on the seller's side. */
export function Problem() {
  return (
    <div data-example className="mt-12">
      <p className="sr-only">An example with a made-up price.</p>
      <ul className="grid gap-4 lg:grid-cols-2 lg:gap-8">
        {BEFORE_AFTER.map(({ title, answer, points }, index) => {
          const proven = index === 1;
          const Icon = proven ? ShieldCheck : CircleHelp;
          return (
            <li key={title} className={cn("rounded-panel p-6 sm:p-8", proven ? "bg-surface shadow-panel" : "border border-line-strong")}>
              <h3 className="text-muted">{title}</h3>
              <p className="mt-4 text-heading">
                <ExampleText>{answer}</ExampleText>
              </p>
              <ul className="mt-6 space-y-3 border-t pt-6">
                {points.map((point) => (
                  <li key={point} className="flex gap-3">
                    <Icon className={cn("mt-0.5 size-5 shrink-0", proven ? "text-teal" : "text-copper")} aria-hidden="true" />
                    {point}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 text-note text-muted">The question was: “What does the Team plan cost for 50 people?”</p>
    </div>
  );
}

export function Facts({ items }: { items: readonly TextItem[] }) {
  return (
    <ul className={cn("mt-12 grid gap-8 sm:grid-cols-2", items.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
      {items.map(({ title, detail }) => (
        <li key={title} className="border-t border-ink pt-4">
          <h3 className="text-heading">{title}</h3>
          <p className="mt-2 max-w-measure text-muted">{detail}</p>
        </li>
      ))}
    </ul>
  );
}

export function UseCases() {
  return (
    <ul className="mt-12 divide-y border-y">
      {USE_CASES.map(({ title, detail, question, answer }) => (
        <li key={title} className="grid gap-4 py-6 lg:grid-cols-2 lg:gap-16 lg:py-8">
          <div>
            <h3 className="text-heading">{title}</h3>
            <p className="mt-1 text-muted">{detail}</p>
          </div>
          <div data-example>
            <p className="sr-only">Example</p>
            <p>“{question}”</p>
            <p className="mt-1 text-heading">
              <ExampleText>{answer}</ExampleText>
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Questions() {
  return (
    <div className="divide-y border-y">
      {QUESTIONS.map(({ title, detail }) => (
        <details key={title} className="group">
          <summary className="flex min-h-11 list-none items-center justify-between gap-4 py-4 [&::-webkit-details-marker]:hidden">
            <h3 className="font-medium">{title}</h3>
            <ChevronDown
              className="size-5 shrink-0 text-muted transition-transform duration-move ease-out group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <p className="max-w-measure pb-6 text-muted">{detail}</p>
        </details>
      ))}
    </div>
  );
}
