import { Bot, Check, ChevronDown, MessageCircle, UserRound } from "lucide-react";
import { ACCESS_FACTS, ACCESS_WAYS } from "@/lib/plain-language";

const ICONS = [UserRound, MessageCircle, Bot];
/** Where each way in starts, and what makes its line darker. */
const LINES = [
  { y: 50, lit: "group-has-[li:nth-child(1):hover]:stroke-ink" },
  { y: 150, lit: "group-has-[li:nth-child(2):hover]:stroke-ink" },
  { y: 250, lit: "group-has-[li:nth-child(3):hover]:stroke-ink" },
];

/** Three ways in, one agent. */
export function OpenAccess() {
  return (
    <div className="group mt-12 grid items-center gap-4 lg:grid-cols-[minmax(0,1fr)_6rem_minmax(0,1fr)] lg:gap-0">
      <ul className="grid gap-4">
        {ACCESS_WAYS.map(({ title, detail }, index) => {
          const Icon = ICONS[index] ?? Bot;
          return (
            <li data-home-card key={title} className="flex gap-4 rounded-panel bg-surface p-4 shadow-panel sm:p-6">
              <Icon className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <h3 className="font-medium">{title}</h3>
                <p className="mt-1 text-muted">{detail}</p>
              </div>
            </li>
          );
        })}
      </ul>
      <ChevronDown className="mx-auto size-6 text-line-strong lg:hidden" aria-hidden="true" />
      <svg aria-hidden="true" viewBox="0 0 96 300" preserveAspectRatio="none" className="h-full w-full max-lg:hidden">
        {LINES.map(({ y, lit }) => (
          <path
            key={y}
            d={`M0 ${y} C48 ${y} 48 150 96 150`}
            fill="none"
            className={`stroke-line-strong transition-colors ${lit}`}
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>
      <div data-home-card className="rounded-panel bg-surface p-4 shadow-panel sm:p-8">
        <h3 className="text-heading">Your agent</h3>
        <ul className="mt-4 space-y-3">
          {ACCESS_FACTS.map((fact) => (
            <li key={fact} className="flex gap-3">
              <Check className="mt-0.5 size-5 shrink-0 text-teal" aria-hidden="true" />
              {fact}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
