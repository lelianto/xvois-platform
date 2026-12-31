"use client";

import Image from "next/image";
import { useState } from "react";
import { siteApi } from "@/lib/sites-client";
import { cn } from "@/lib/utils";

/** The size that websites make these pictures for. */
const RATIO = 1200 / 630;

/**
 * The picture that a website chose for links to it. Under it is a placeholder in the same place, so a card never changes its size:
 * while the picture loads, and for a website without one. A logo or another odd shape is shown whole, not cut.
 */
export function SitePicture({ domain, name }: { domain: string; name: string }) {
  const [shape, setShape] = useState<"cover" | "contain" | null>(null);
  const [failed, setFailed] = useState(false);
  const letter = [...(name.trim() || domain)][0]?.toUpperCase();
  return (
    <span aria-hidden="true" style={{ aspectRatio: RATIO }} className="relative block w-full overflow-clip border-b bg-stage">
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="display flex size-16 items-center justify-center rounded-panel bg-surface text-heading shadow-panel">
          {letter}
        </span>
      </span>
      {failed ? null : (
        // The owner-only route needs the browser session, which the image optimizer cannot forward.
        <Image
          src={siteApi(domain, "/picture")}
          alt=""
          fill
          unoptimized
          loading="lazy"
          onError={() => setFailed(true)}
          onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
            const ratio = naturalWidth / naturalHeight;
            setShape(naturalWidth >= 400 && ratio > 1.4 && ratio < 2.6 ? "cover" : "contain");
          }}
          className={cn(
            "absolute inset-0 size-full transition-opacity duration-move ease-out",
            shape ? "opacity-100" : "opacity-0",
            shape === "contain" ? "bg-surface object-contain p-6" : "object-cover",
          )}
        />
      )}
    </span>
  );
}
