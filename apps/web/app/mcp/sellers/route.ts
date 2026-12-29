import { getSellerMcp, sellerMcpPreflight } from "@/lib/server/seller-mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The MCP server for buyers: find sellers, ask them and get signed quotes. Public, without an account. */
export const POST = (request: Request): Promise<Response> => getSellerMcp()(request);
export const OPTIONS = sellerMcpPreflight;
