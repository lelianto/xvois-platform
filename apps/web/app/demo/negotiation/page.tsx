import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ToolPage } from "@/components/tool-page";
import { negotiationDemoEnabled } from "@/lib/server/negotiation-demo";
import { NegotiationWalkthrough } from "./walkthrough";
import { sharePage } from "@/lib/server/share";

export const dynamic = "force-dynamic";
export const generateMetadata = (): Promise<Metadata> =>
  sharePage("demo-negotiation", {
    title: "Simulasi negosiasi harga",
    description: "Lihat bagaimana agen pembeli dan agen penjual mencapai harga. Ini simulasi, bukan penawaran.",
    robots: { index: false, follow: false },
  });

export default function NegotiationDemoPage() {
  if (!negotiationDemoEnabled()) notFound();
  return (
    <ToolPage
      title="Negosiasi harga"
      lead="CONTOH · Ikuti simulasi sekitar satu menit, dari percobaan diskon 90% sampai kesepakatan yang dapat diverifikasi."
    >
      <NegotiationWalkthrough />
    </ToolPage>
  );
}
