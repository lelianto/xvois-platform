import { z } from "zod";

const domain = z
  .string()
  .max(253)
  .regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])$/);
const pilotOffer = z.strictObject({
  offerId: z.string().min(1).max(200),
  description: z.string().min(1).max(2_000),
  emailsPerPack: z.number().int().min(1).max(100_000_000),
  maxPacks: z.number().int().min(1).max(1_000),
});
const pilotSchema = z
  .array(
    z
      .strictObject({
        domain,
        remote: z.literal(true).optional(),
        ownerApproved: z.literal(true).optional(),
        offers: z
          .array(pilotOffer)
          .max(6)
          .refine((offers) => new Set(offers.map(({ offerId }) => offerId)).size === offers.length)
          .default([]),
      })
      .refine(({ remote, ownerApproved, offers }) => (ownerApproved ? !remote && !offers.length : offers.length > 0)),
  )
  .min(2)
  .max(4)
  .refine((sellers) => new Set(sellers.map((seller) => seller.domain)).size === sellers.length);
export type OfferComparisonPilot = z.output<typeof pilotSchema>;

/** The pilot is off unless two or more sellers explicitly supplied comparable, reviewed packages. */
export function offerComparisonPilot(value: string | undefined): OfferComparisonPilot | undefined {
  if (!value || value.length > 60_000) return undefined;
  try {
    return pilotSchema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}
