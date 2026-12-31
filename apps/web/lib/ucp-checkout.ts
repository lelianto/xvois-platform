export const CHECKOUT_CAPABILITY = "dev.ucp.shopping.checkout";
export const UCP_VERSION = "2026-08-25";

export type UcpPartnerOffer = { seller: string; offer: string };
export type SellerCheckout = {
  id: string;
  currency: string;
  amount: number;
  status: "review" | "pending" | "confirmed" | "closed";
  href?: string;
  order?: string;
};
