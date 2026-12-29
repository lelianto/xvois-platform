import { BadgeCheck, Check, ExternalLink, MapPin } from "lucide-react";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { formatMoney } from "@/lib/quote-check";
import { checkSignature, type SignatureCheck } from "@/lib/signed-price";
import { priceText, type VoisLanguage, type VoisOffer, type VoisResult } from "@/lib/vois-shop";

export function saferSellerUrl(value: string): string | undefined {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);
  return url.protocol === "https:" && !url.username && !url.password ? url.href : undefined;
}

/** Says if the seller really signed this price. The browser checks it with the key from the website of the seller. */
function Signature({ offer, language }: { offer: VoisOffer; language: VoisLanguage }) {
  const { quote, domain, id: offerId } = offer;
  const [check, setCheck] = useState<SignatureCheck>();
  useEffect(() => {
    if (!quote || !offerId) return;
    let active = true;
    setCheck(undefined);
    checkSignature(quote, { domain, offerId }).then(
      (signed) => active && setCheck(signed.check),
      () => active && setCheck({ status: "unchecked", missing: false }),
    );
    return () => {
      active = false;
    };
  }, [quote, domain, offerId]);
  if (!quote || !offerId) return null;
  const t = (en: string, indo: string) => (language === "id" ? indo : en);
  const until = new Date(quote.validUntil).toLocaleTimeString(language === "id" ? "id-ID" : "en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (check?.status === "verified") {
    return (
      <p role="status" className="flex gap-2 text-note text-teal-ink">
        <BadgeCheck className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        {t(
          `Verified: signed by ${domain}. The price is valid until ${until}.`,
          `Terverifikasi: ditandatangani ${domain}. Harga berlaku sampai ${until}.`,
        )}
      </p>
    );
  }
  const text = !check
    ? t("Checking the signature…", "Memeriksa tanda tangan…")
    : check.status === "expired"
      ? t("This price has expired. Ask again for a new one.", "Harga ini sudah kedaluwarsa. Tanyakan lagi untuk harga baru.")
      : check.status === "invalid"
        ? t("The signature does not match. Do not use this price.", "Tanda tangannya tidak cocok. Jangan pakai harga ini.")
        : check.status === "unchecked" && check.missing
          ? t(
              `Not verified: ${domain} has not put its key on its website.`,
              `Belum terverifikasi: ${domain} belum memasang kuncinya di situsnya.`,
            )
          : t("The signature could not be checked now.", "Tanda tangannya belum bisa diperiksa sekarang.");
  return (
    <p role="status" className={check?.status === "invalid" ? "text-note text-danger" : "text-note text-muted"}>
      {text}
    </p>
  );
}

export function VoisOrder({
  result,
  language,
  onEdit,
  onCheckout,
  onChoose,
}: {
  result: VoisResult;
  language: VoisLanguage;
  onEdit: () => void;
  onCheckout: () => void;
  onChoose: (offer: VoisOffer) => void;
}) {
  const [offer, ...alternatives] = result.offers;
  if (!offer) return null;
  const id = language === "id";
  const t = (en: string, indo: string) => (id ? indo : en);
  const unknown = t("Unknown", "Belum diketahui");
  const money = (amount: number | null, currency = offer.currency) => (amount === null ? unknown : formatMoney({ amount, currency }));
  const isCatalog = offer.kind === "catalog";
  const matchingUnits = offer.packGrams ? `${offer.quantity} × ${offer.packGrams / 1000} kg` : String(offer.quantity);
  const checks = [
    t(
      `A match for ${result.need.product} in the ${isCatalog ? "seller catalog" : "seller’s public listings"}.`,
      `Cocok dengan kebutuhan ${result.need.product} di ${isCatalog ? "katalog penjual" : "etalase publik penjual"}.`,
    ),
    offer.stock === "confirmed"
      ? t("The seller confirmed current availability.", "Penjual mengonfirmasi stok saat dicek.")
      : offer.stock === "listed"
        ? t("The seller’s page lists it as in stock.", "Halaman penjual mencantumkan stok tersedia.")
        : offer.packGrams
          ? t(`The listed pack size is ${offer.packGrams / 1000} kg.`, `Ukuran kemasan yang tercantum adalah ${offer.packGrams / 1000} kg.`)
          : t(
              `The listed price for this quantity is ${money(offer.items)}.`,
              `Harga barang untuk jumlah ini tercantum ${money(offer.items)}.`,
            ),
    result.need.budget
      ? offer.total !== null
        ? t("The checked total is within your budget.", "Total yang dicek masih dalam anggaran.")
        : t(
            "The known price fits your budget. Extra costs may still apply.",
            "Harga yang diketahui masuk anggaran. Biaya lain masih mungkin berlaku.",
          )
      : null,
  ];
  const caveats = [
    offer.stock === "unknown" ? t("Current stock is unconfirmed.", "Stok saat ini belum terkonfirmasi.") : null,
    offer.total === null ? t("The final amount is unconfirmed.", "Jumlah akhir belum terkonfirmasi.") : null,
    result.need.city
      ? t(`Shipping to ${result.need.city} needs seller confirmation.`, `Pengiriman ke ${result.need.city} perlu konfirmasi penjual.`)
      : null,
    result.need.deadline
      ? t(`Arrival by ${result.need.deadline} is unconfirmed.`, `Tiba sebelum ${result.need.deadline} belum terkonfirmasi.`)
      : null,
  ].filter(Boolean);
  const fields = [
    [t("Seller", "Penjual"), offer.seller],
    [t("Quantity", "Jumlah"), matchingUnits],
    [t("Items", "Harga barang"), priceText({ ...offer, total: null }, language)],
    [t("Shipping", "Ongkir"), money(offer.shipping)],
    [t("Tax", "Pajak"), money(offer.tax)],
    [t("Total", "Total"), money(offer.total)],
  ];
  return (
    <article className="space-y-4 rounded-panel border bg-surface p-4">
      <div>
        <p className="text-note font-medium text-teal-ink">{t("Vois recommends", "Rekomendasi Vois")}</p>
        <h3 className="mt-1 text-heading font-semibold break-words">{offer.title}</h3>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-note text-muted">
          <MapPin className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">{offer.seller}</span>
          {offer.sponsored ? <Badge>{t("Paid XVOIS seller", "Penjual berbayar XVOIS")}</Badge> : null}
        </div>
      </div>
      <ul className="space-y-2">
        {checks.map((reason) =>
          reason ? (
            <li key={reason} className="flex gap-2 text-note">
              <Check className="mt-0.5 size-4 shrink-0 text-teal" aria-hidden="true" />
              {reason}
            </li>
          ) : null,
        )}
      </ul>
      <Signature offer={offer} language={language} />
      {caveats.length ? <p className="text-note text-muted">{caveats.join(" ")}</p> : null}
      <div className="border-t pt-3 text-note text-muted">
        <a
          href={saferSellerUrl(offer.source)}
          target="_blank"
          rel="noopener noreferrer"
          className="underline underline-offset-4 text-teal-ink"
        >
          {t("Seller source", "Sumber penjual")} · {offer.domain}
        </a>
        <p className="mt-1">
          {t("Checked", "Dicek")} ·{" "}
          <time dateTime={offer.checkedAt}>{new Date(offer.checkedAt).toLocaleString(id ? "id-ID" : "en-US")}</time>
        </p>
      </div>
      {alternatives.length > 0 ? (
        <Fold
          open={(result.need.count ?? 0) > 1}
          summary={t(`Other options (${alternatives.length})`, `Pilihan lain (${alternatives.length})`)}
        >
          <ul className="space-y-2 pb-2 text-note text-muted">
            {alternatives.map((item, index) => {
              const lessStock = offer.stock !== "unknown" && item.stock === "unknown";
              const otherMoney = item.currency !== offer.currency || item.period !== offer.period;
              const moreCost = (item.total ?? item.items) > (offer.total ?? offer.items);
              const reason = lessStock
                ? t("Current stock is less certain.", "Stok saat ini kurang pasti.")
                : offer.total !== null && item.total === null
                  ? t("The final amount is unconfirmed.", "Jumlah akhirnya belum terkonfirmasi.")
                  : otherMoney
                    ? t("Its price is in another currency or period.", "Harganya memakai mata uang atau periode lain.")
                    : moreCost
                      ? t("Its known cost is higher.", "Biaya yang diketahui lebih tinggi.")
                      : t("The checked information is comparable.", "Informasi yang berhasil dicek setara.");
              return (
                <li key={`${item.domain}-${item.id ?? index}`} className="flex items-start justify-between gap-3">
                  <p className="min-w-0 break-words">
                    <span className="font-medium text-ink">{item.seller}</span> · {item.title}, {priceText(item, language)}. {reason}
                  </p>
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-label={t(`Show ${item.title} from ${item.seller}`, `Lihat ${item.title} dari ${item.seller}`)}
                    onClick={() => onChoose(item)}
                  >
                    {t("Show", "Lihat")}
                  </Button>
                </li>
              );
            })}
          </ul>
        </Fold>
      ) : null}
      <div className="rounded-control bg-canvas p-3">
        <h4 className="font-semibold">{t("Order summary", "Ringkasan pesanan")}</h4>
        <dl className="mt-2 space-y-1 text-note">
          {fields.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt className="text-muted">{label}</dt>
              <dd className="min-w-0 text-right break-words tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-wrap gap-2">
        {isCatalog ? (
          <Button onClick={onCheckout}>{t("Continue to checkout", "Lanjut checkout")}</Button>
        ) : (
          <a
            href={saferSellerUrl(offer.handoff)}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-ink px-4 text-surface"
          >
            {t("Continue on seller’s site", "Lanjut di situs penjual")} <ExternalLink className="size-4" aria-hidden="true" />
          </a>
        )}
        <Button variant="secondary" onClick={onEdit}>
          {t("Edit", "Ubah")}
        </Button>
      </div>
    </article>
  );
}
