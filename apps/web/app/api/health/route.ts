import { createHealth } from "@/lib/server/health";
import { getPlatform } from "@/lib/server/platform";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 200 while this server and its store answer, else 503. For uptime checks. */
export const GET = createHealth({ store: () => getPlatform().store });
