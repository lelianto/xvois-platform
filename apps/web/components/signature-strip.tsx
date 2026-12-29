import type { Tone } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

const BARS = 64;
const HEIGHT = 40;
const COLORS: Record<Tone, string> = {
  neutral: "text-line-strong",
  success: "text-teal",
  attention: "text-copper",
  danger: "text-danger",
};

/** The 64 bytes of an Ed25519 signature. Anything else is drawn as unsigned. */
function bytesOf(signature: string | undefined): number[] {
  if (!signature || !/^[A-Za-z0-9_-]+$/.test(signature)) return [];
  const binary = atob(signature.replace(/-/g, "+").replace(/_/g, "/"));
  return Array.from(binary.slice(0, BARS), (character) => character.charCodeAt(0));
}

/**
 * Draws a signature: one bar for each byte, as tall as its value. Every quote gets its own pattern, and a quote that is
 * not signed is a flat line. The words next to it say the same, so screen readers skip the drawing.
 */
export function SignatureStrip({ signature, tone }: { signature?: string; tone: Tone }) {
  const bytes = bytesOf(signature);
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${BARS * 4 - 2} ${HEIGHT}`}
      preserveAspectRatio="none"
      className={cn("block h-10 w-full transition-colors", COLORS[tone], bytes.length > 0 && tone === "success" && "signature-drawn")}
    >
      {Array.from({ length: BARS }, (_, index) => {
        const height = 2 + ((bytes[index] ?? 0) / 255) * (HEIGHT - 2);
        // biome-ignore lint/suspicious/noArrayIndexKey: a bar is its position.
        return <rect key={index} x={index * 4} y={(HEIGHT - height) / 2} width={2} height={height} fill="currentColor" />;
      })}
    </svg>
  );
}
