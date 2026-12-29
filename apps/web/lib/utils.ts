import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/** The named steps from globals.css, so a later class replaces an earlier one of the same kind when classes are merged. */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["note", "body", "field", "lead", "heading", "title", "figure"] }],
      rounded: [{ rounded: ["control", "panel", "stage"] }],
      "max-w": [{ "max-w": ["page", "app", "measure", "dialog", "bar"] }],
      duration: [{ duration: ["quick", "move", "enter"] }],
      shadow: [{ shadow: ["panel", "overlay"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

const DATE = new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" });
export const formatDate = (iso: string) => (Number.isNaN(Date.parse(iso)) ? "an unknown date" : DATE.format(new Date(iso)));
