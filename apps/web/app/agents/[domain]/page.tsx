import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AgentView } from "@/components/sites/agent-view";
import { agentPath } from "@/lib/quote-path";
import { findAgent } from "@/lib/server/public-agent";
import { agentSummary, shareAgent } from "@/lib/server/share";
import { plainText } from "@/lib/sites-client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ domain: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const agent = await findAgent((await params).domain);
  if (!agent) notFound();
  const name = plainText(agent.name);
  return shareAgent(agent, {
    title: `Ask ${name} (${agent.domain})`,
    shareTitle: `Ask ${name} for a price`,
    description: agentSummary(agent),
    path: agentPath(agent.domain),
  });
}

export default async function AgentPage({ params }: Props) {
  const agent = await findAgent((await params).domain);
  if (!agent) notFound();
  return <AgentView agent={agent} />;
}
