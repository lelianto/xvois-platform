import { Check, ChevronDown, CircleHelp, Laptop, Package, ShieldCheck, Wrench } from "lucide-react";
import { QUESTIONS, type TextItem, USE_CASES } from "@/lib/plain-language";
import { cn } from "@/lib/utils";
import styles from "./questions.module.css";

const PRICE_SOURCES = [
  {
    title: "An agent that reads the page",
    detail: "The public page leaves the agent to interpret the price and its terms.",
    points: ["Is the listed price for one user or the whole team?", "Has the price changed?", "Where did that price come from?"],
    icon: CircleHelp,
  },
  {
    title: "A Buyer Agent that asks a Seller Agent",
    detail: "The seller’s agent can return a signed quote for the requested quantity.",
    points: [
      "The seller approved the price.",
      "The quote identifies its pricing source when available.",
      "The signature can be checked for changes.",
    ],
    icon: ShieldCheck,
  },
] as const;

const useCaseIcons = [Laptop, Wrench, Package] as const;

export function Problem() {
  return (
    <div data-home-visual="price-sources" className="mt-12">
      <ul className="grid gap-4 lg:grid-cols-2 lg:gap-6">
        {PRICE_SOURCES.map(({ title, detail, points, icon: Icon }, index) => (
          <li
            data-home-card
            key={title}
            className={cn("grid content-start gap-4 rounded-panel p-6 sm:p-8", index ? "bg-teal-tint" : "bg-surface")}
          >
            <h3 className="flex items-center gap-3 text-heading">
              <Icon aria-hidden="true" className={cn("size-6 shrink-0", index ? "text-teal" : "text-copper")} />
              {title}
            </h3>
            <p className="max-w-measure text-muted">{detail}</p>
            <ul className="space-y-2">
              {points.map((point) => (
                <li key={point} className="flex gap-3">
                  {index ? (
                    <Check aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-teal" />
                  ) : (
                    <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center">
                      <span className="size-1 rounded-full bg-copper" />
                    </span>
                  )}
                  {point}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Facts({ items }: { items: readonly TextItem[] }) {
  return (
    <ul
      data-home-card
      className={cn(
        "mt-8 grid gap-6 rounded-panel bg-canvas p-6 sm:grid-cols-2 sm:gap-8 sm:p-8",
        items.length === 4 ? "lg:grid-cols-4" : "lg:grid-cols-3",
      )}
    >
      {items.map(({ title, detail }) => (
        <li key={title}>
          <h3 className="text-heading">{title}</h3>
          <p className="mt-2 max-w-measure text-muted">{detail}</p>
        </li>
      ))}
    </ul>
  );
}

export function UseCases() {
  return (
    <ul className="mt-8 grid gap-4 sm:grid-cols-3 lg:gap-6">
      {USE_CASES.map(({ title, detail }, index) => {
        const Icon = useCaseIcons[index];
        return (
          <li data-home-card key={title} className="rounded-panel bg-canvas p-6">
            {Icon ? <Icon aria-hidden="true" className="mb-4 size-6 text-ink" /> : null}
            <h3 className="text-heading">{title}</h3>
            <p className="mt-2 text-muted">{detail}</p>
          </li>
        );
      })}
    </ul>
  );
}

export function Questions() {
  return (
    <div className="grid gap-2">
      {QUESTIONS.map(({ title, detail }) => (
        <details data-home-card key={title} className={cn(styles.item, "group rounded-control bg-canvas")}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 rounded-control px-4 py-3 sm:px-6 [&::-webkit-details-marker]:hidden">
            <h3 className="font-medium">{title}</h3>
            <ChevronDown
              className="size-5 shrink-0 text-muted motion-safe:transition-transform motion-safe:duration-move motion-safe:ease-out group-open:rotate-180"
              aria-hidden="true"
            />
          </summary>
          <p className="max-w-measure px-4 pb-4 text-muted sm:px-6">{detail}</p>
        </details>
      ))}
    </div>
  );
}
