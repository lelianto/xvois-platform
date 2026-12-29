import { quoteSchema } from "@xvois/trust";
import { z } from "zod";

export function GET() {
  return Response.json(z.toJSONSchema(quoteSchema), { headers: { "Access-Control-Allow-Origin": "*" } });
}
