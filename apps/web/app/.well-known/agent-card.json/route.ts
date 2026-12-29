import { getCommerceHttp } from "@/lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (): Response => getCommerceHttp().agentCard();
