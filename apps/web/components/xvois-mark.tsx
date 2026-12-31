import Image from "next/image";
import { cn } from "@/lib/utils";

const NAME = "XVOIS";

/** The logo symbol. `alt` is empty where the wordmark next to it already says the name. */
export function XvoisMark({
  width = 36,
  alt = "",
  className,
  eager = false,
}: {
  width?: number;
  alt?: string;
  className?: string;
  eager?: boolean;
}) {
  return (
    <Image
      src={width > 48 ? "/brand/xvois-symbol.webp" : "/brand/xvois-symbol-small.webp"}
      alt={alt}
      width={width}
      height={Math.round((width * 2) / 3)}
      loading={eager ? "eager" : "lazy"}
      className={cn("shrink-0", className)}
    />
  );
}

/** Symbol and wordmark, as one row. With `compact`, a phone shows the symbol only, to leave room for the links. */
export function XvoisLogo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="sr-only">{NAME}</span>
      <XvoisMark eager />
      <span aria-hidden="true" className={cn("wordmark", compact && "max-sm:hidden")}>
        <span className="wordmark-x">x</span>vois
      </span>
    </span>
  );
}
