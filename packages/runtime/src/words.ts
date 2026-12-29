export const words = (text: string) => new Set(text.split(" "));

const STOPWORDS = words(
  "a an and any are as at be by can could did do does for from give has have how i if in is it its me my of on or our please so tell that the their them then there they this to us was we what when where which who why will with would you your get need want many use used using available there happen happens affect " +
    "ada adalah agar akan aku anda apa apakah atau bagaimana bagi bisa boleh buat dalam dan dari dengan di dong gimana ini itu juga kah kalau kalian kami kamu ke kita mana mau nya oleh pada para saja saya seperti siapa sih tolong cara banyak terjadi pakai dipakai memakai gunakan digunakan menggunakan tersedia punya memiliki lewat melalui via untuk yang ya",
);
/** Common words that sites and buyers write in different languages. Each group counts as one word. */
const SAME_WORDS = [
  "email emails mail surel",
  "message messages pesan",
  "send sends sending kirim mengirim pengiriman",
  "pay pays paid payment payments bayar membayar pembayaran",
  "refund refunds",
  "encrypt encrypts encrypted encryption enkripsi dienkripsi terenkripsi",
  "training pelatihan",
  "cancel cancels canceled cancelled canceling cancelling cancellation batal pembatalan membatalkan dibatalkan",
  "subscription subscriptions langganan berlangganan",
  "free gratis",
  "contact kontak hubungi menghubungi",
  "support bantuan dukungan help",
  "open opening hours buka jam",
  "address location alamat lokasi",
  "delivery shipping pengantaran",
  "room rooms kamar",
  "book booking reservation reservasi",
  "service services layanan jasa",
  "product products produk",
  "customer customers pelanggan",
  "security secure keamanan aman",
  "trial percobaan",
  "schedule scheduled scheduling schedules jadwal terjadwal penjadwalan",
  "monitor monitoring pantau pemantauan memantau dipantau",
  "alert alerts notifikasi peringatan",
  "retry retries ulang mengulang",
  "often every interval sering setiap tiap",
  "accept accepts accepted menerima diterima terima",
  "integrate integrates integrated integration integrations connect connects connected terhubung integrasi terintegrasi",
  "founder founders founded pendiri didirikan mendirikan",
].map((group) => group.split(" "));
const CANONICAL = new Map(SAME_WORDS.flatMap((group) => group.map((word) => [word, group[0] ?? word] as const)));

const SCALE: Record<string, number> = { k: 1e3, rb: 1e3, ribu: 1e3, thousand: 1e3, m: 1e6, jt: 1e6, juta: 1e6, million: 1e6 };

/** "1 million", "1.000.000" and "1,000,000" become one word. A letter only counts right behind the number: "100k", not "1 MB". */
export const plainNumbers = (text: string) =>
  text
    .replace(/(?<![\d.,])\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*(?![\d]|[.,]\d)/g, (number) => number.replace(/[.,]/g, ""))
    .replace(
      /(?<![\d.,])(\d{1,6})(?:(k|m|rb|jt)|\s?(ribu|thousand|juta|million))(?!\p{L})/giu,
      (_all, number: string, short?: string, long?: string) => String(Number(number) * (SCALE[(short ?? long ?? "").toLowerCase()] ?? 1)),
    );

export function tokenize(text: string): string[] {
  const parts = plainNumbers(text)
    .replace(/pengembalian (?:dana|uang)|uang kembali/gi, "refund")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  return (parts ?? []).filter((word) => !STOPWORDS.has(word)).map((word) => CANONICAL.get(word) ?? stem(word));
}

/** Joins the common English forms of a word, such as "retries", "retrying" and "retry". */
function stem(word: string): string {
  const base = word
    .replace(/(?<=\p{L}{3})ie[sd]$/u, "y")
    .replace(/(?<=\p{L}{4})(?:ing|ed)$/u, "")
    .replace(/(?<=\p{L}{2}[^s])s$/u, "");
  return base.length > 4 ? base.replace(/e$/, "") : base;
}
