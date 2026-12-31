import { type NextRequest, NextResponse } from "next/server";
import { offerComparisonPilot } from "./lib/offer-comparison-pilot";
import { sellerOfQuotePath } from "./lib/quote-path";
import { contentSecurityPolicy } from "./lib/security-headers";

/** Gives each page its own script nonce. Next.js reads it from the request header and adds it to its scripts. */
export function proxy(request: NextRequest): NextResponse {
  if (request.nextUrl.pathname === "/bridge/action-bridge.html") {
    const response = NextResponse.next();
    response.headers.set(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors *; base-uri 'none'; form-action 'none'",
    );
    return response;
  }
  const policy = contentSecurityPolicy({
    nonce: Buffer.from(crypto.randomUUID()).toString("base64"),
    development: process.env.NODE_ENV === "development",
    seller: sellerOfQuotePath(request.nextUrl.pathname),
    sellers:
      request.nextUrl.pathname === "/compare"
        ? offerComparisonPilot(process.env.XVOIS_OFFER_COMPARISON_PILOT)?.map(({ domain }) => domain)
        : undefined,
  });
  const headers = new Headers(request.headers);
  headers.set("Content-Security-Policy", policy);
  const directory = request.nextUrl.pathname === "/agents";
  const response =
    directory && request.headers.get("accept")?.includes("text/html")
      ? NextResponse.rewrite(new URL("/seller-directory", request.url), { request: { headers } })
      : NextResponse.next({ request: { headers } });
  response.headers.set("Content-Security-Policy", policy);
  if (directory) response.headers.append("Vary", "Accept");
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|api/|.*\\.json$).*)"],
};
