import { cn } from "@/lib/utils";

/** Raw data, such as a request or an answer. With `full` nothing is cut off, for text that people copy. */
export function CodeBlock({ children, full = false }: { children: string; full?: boolean }) {
  return (
    <pre
      className={cn(
        "overflow-auto rounded-control bg-canvas px-4 py-3 font-mono text-note break-words whitespace-pre-wrap",
        !full && "max-h-40",
      )}
    >
      {children}
    </pre>
  );
}
