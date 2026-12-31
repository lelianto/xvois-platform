"use client";

import Image from "next/image";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SHARE_NOTE } from "@/lib/plain-language";

/** What a chat shows for a link to the agent. It stands still until the owner wants to see it move. */
export function LinkPreview({ page, name }: { page: string; name: string }) {
  const [moving, setMoving] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) return <p className="text-muted">The picture cannot be shown right now. Open this menu again in a minute.</p>;
  return (
    <div className="max-w-measure">
      <Image
        src={`${new URL(page).pathname}/preview.${moving ? "gif" : "png"}`}
        alt={`Preview for links to ${name}: a question, and the answer of your agent.`}
        width={1200}
        height={630}
        sizes="(max-width: 40rem) calc(100vw - 2rem), 38rem"
        unoptimized={moving}
        loading={moving ? "eager" : "lazy"}
        onError={() => setFailed(true)}
        className="block h-auto w-full rounded-panel bg-stage shadow-panel"
      />
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <Button variant="secondary" onClick={() => setMoving(!moving)}>
          {moving ? "Stop the motion" : "Play the motion"}
        </Button>
        <p className="text-note text-muted">{SHARE_NOTE}</p>
      </div>
    </div>
  );
}
