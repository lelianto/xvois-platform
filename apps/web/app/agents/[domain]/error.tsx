"use client";

import { ToolPage } from "@/components/tool-page";
import { Button } from "@/components/ui/button";

/** Shown when the data of the agent cannot be read. An unknown agent gives a 404 instead. */
export default function AgentError() {
  return (
    <ToolPage title="This agent cannot be shown now" lead="Something went wrong on our side. Try again in a few minutes.">
      <div className="mt-8 text-center">
        <Button onClick={() => window.location.reload()}>Try again</Button>
      </div>
    </ToolPage>
  );
}
