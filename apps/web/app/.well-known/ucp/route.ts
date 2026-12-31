import { ucpProfile } from "@/lib/server/ucp-checkout";

export function GET() {
  return Response.json(ucpProfile());
}
