"use client";

import { ExternalLink, Keyboard, X } from "lucide-react";
import Image from "next/image";
import { usePathname } from "next/navigation";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { EmailCode } from "@/components/account/email-code";
import { GoogleLink } from "@/components/account/google-link";
import { refreshSession, useSession } from "@/components/account/session";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/input";
import { Notice } from "@/components/ui/notice";
import { saferSellerUrl, VoisOrder } from "@/components/vois-order";
import { type LiveProblem, useVoisLive } from "@/components/vois-live";
import { type SpeechProblem, useBrowserSpeech } from "@/components/vois-speech";
import { ApiError, api } from "@/lib/api-client";
import { formatMoney } from "@/lib/quote-check";
import {
  spokenChoice,
  type VoisAnswer,
  type VoisLanguage,
  type VoisLine,
  type VoisOffer,
  type VoisResult,
  voisLanguage,
  WAKE,
} from "@/lib/vois-shop";
import { cn } from "@/lib/utils";
import styles from "@/components/vois-mascot.module.css";

type Turn = VoisLine & { id: number };
type Phase = "idle" | "thinking" | "ready" | "error";
type Checkout = { state: "signin" } | { state: "checking" } | { state: "changed" | "ready" | "over"; offer: VoisOffer; earlier: VoisOffer };
const MAX_WORDS = 600;
const DRAFT_KEY = "xvois.vois.conversation";

/** Many people in Indonesia use an English browser, and speech recognition has to know the language before it listens. */
function likelyIndonesian() {
  return (
    navigator.languages.some((locale) => /^id\b/i.test(locale)) ||
    /^Asia\/(Jakarta|Pontianak|Makassar|Jayapura)$/.test(Intl.DateTimeFormat().resolvedOptions().timeZone)
  );
}

function samePrice(a: VoisOffer, b: VoisOffer) {
  return (
    a.currency === b.currency &&
    a.items === b.items &&
    a.total === b.total &&
    a.shipping === b.shipping &&
    a.tax === b.tax &&
    a.handoff === b.handoff &&
    a.stock === b.stock &&
    a.quote?.offer.fingerprint === b.quote?.offer.fingerprint
  );
}

/**
 * Vois, the helper in the corner. One tap on it starts to listen, with the speech of the browser. `live` tells whether
 * Gemini Live can stand in where the browser cannot hear or speak, and `chat` whether DeepSeek reads the sentences.
 */
export function Vois({ live: canGoLive, chat }: { live: boolean; chat: boolean }) {
  const [open, setOpen] = useState(false);
  const [greeting, setGreeting] = useState(false);
  const [draft, setDraft] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [language, setLanguage] = useState<VoisLanguage>("en");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [result, setResult] = useState<VoisResult>();
  const [checkout, setCheckout] = useState<Checkout>();
  const [problem, setProblem] = useState("");
  const [typing, setTyping] = useState(false);
  const [saved, setSaved] = useState(false);
  const [viaGoogle, setViaGoogle] = useState(false);
  const [lastQuestion, setLastQuestion] = useState("");
  const session = useSession();
  const pathname = usePathname();
  const mascot = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const order = useRef<HTMLDivElement>(null);
  const lastWords = useRef<HTMLParagraphElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  /** The offers in the order Vois numbered them, for "the second one". */
  const numbered = useRef<VoisOffer[]>([]);
  /** This browser cannot hear, or has no voice for the language, or Gemini Live has no budget left today. */
  const failed = useRef({ browser: false, voice: false, live: false });
  const nextId = useRef(0);
  const requestId = useRef(0);
  const greetingId = useId();
  const id = language === "id";
  const t = (en: string, indo: string) => (id ? indo : en);

  const live = useVoisLive({
    onWords: hearWords,
    onResult: (found) => {
      const last = turns.findLast((turn) => turn.author === "buyer");
      if (last) setLanguage((now) => voisLanguage(last.text, now));
      requestId.current += 1;
      numbered.current = found.offers;
      setCheckout(undefined);
      setResult(found);
      setPhase("ready");
    },
    onChoose: choose,
    onCheckout: () => void checkCheckout(),
    onProblem: (reason) => {
      if (reason === "busy") {
        failed.current.live = true;
        setViaGoogle(false);
        // Without a voice of its own the browser may still hear, and the answers are on the screen.
        if (!failed.current.browser) return void speech.start(language, false);
      }
      explain(reason);
    },
  });
  const speech = useBrowserSpeech({
    onDraft: (text) => setDraft(text.slice(0, MAX_WORDS)),
    onMessage: (text) => void submit(text, true),
    onProblem: (reason) => {
      if (reason === "unsupported" || reason === "voiceless" || reason === "error") {
        failed.current[reason === "voiceless" ? "voice" : "browser"] = true;
        if (canGoLive && !failed.current.live) return goLive();
      }
      if (reason !== "voiceless") explain(reason);
    },
  });
  /** A click on Vois ends these. While Vois reads an answer, a click interrupts it and listens. */
  const talking = live.phase !== "off" || (speech.phase !== "off" && speech.phase !== "speaking");

  useEffect(() => {
    try {
      const previous = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || "null");
      if (previous && Date.now() - previous.at < 3_600_000 && Array.isArray(previous.turns)) {
        setTurns(previous.turns);
        nextId.current = Math.max(0, ...previous.turns.map((turn: Turn) => turn.id)) + 1;
        setResult(previous.result);
        numbered.current = previous.result?.offers ?? [];
        setLastQuestion(previous.lastQuestion || "");
        setLanguage(previous.language === "id" ? "id" : "en");
        setTyping(Boolean(previous.typing));
        setPhase(previous.result?.offers.length ? "ready" : "idle");
        setOpen(Boolean(previous.open));
        if (previous.signingIn && previous.result?.offers.length) setCheckout({ state: "signin" });
      } else if (likelyIndonesian()) setLanguage("id");
    } catch {
      /* app also works without session storage */
    }
    setSaved(true);
    const showGreeting = window.setTimeout(() => setGreeting(true), 500);
    const hideGreeting = window.setTimeout(() => setGreeting(false), 7400);
    return () => {
      window.clearTimeout(showGreeting);
      window.clearTimeout(hideGreeting);
    };
  }, []);

  useEffect(() => {
    if (!saved) return;
    try {
      sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ at: Date.now(), turns, result, language, lastQuestion, open, typing, signingIn: checkout?.state === "signin" }),
      );
    } catch {
      /* a full page navigation may lose this conversation */
    }
  }, [saved, turns, result, language, lastQuestion, open, typing, checkout]);

  useEffect(() => {
    if (open) title.current?.focus({ preventScroll: true });
  }, [open]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: new words also have to come into view.
  useEffect(() => {
    // With an offer, the last words stay in view above it.
    if (log.current)
      log.current.scrollTop =
        result?.offers.length && !checkout
          ? (lastWords.current?.offsetTop ?? order.current?.offsetTop ?? 0) - 16
          : log.current.scrollHeight;
  }, [turns, result, checkout]);

  function goLive() {
    setViaGoogle(true);
    const earlier = turns.slice(-8).map((turn) => `${turn.author === "buyer" ? "Buyer" : "Vois"}: ${turn.text}`);
    void live.start(language, earlier.join("\n"));
  }

  function talk() {
    setProblem("");
    const liveIsLeft = canGoLive && !failed.current.live;
    if (liveIsLeft && (failed.current.browser || failed.current.voice)) return goLive();
    setViaGoogle(false);
    void speech.start(language, liveIsLeft);
  }

  function quiet() {
    live.stop();
    speech.stop();
  }

  function show() {
    setGreeting(false);
    setOpen(true);
    talk();
  }

  function close() {
    quiet();
    setOpen(false);
    window.requestAnimationFrame(() => mascot.current?.focus());
  }

  function type() {
    setTyping(true);
    window.requestAnimationFrame(() => input.current?.focus());
  }

  function explain(problem: LiveProblem | Exclude<SpeechProblem, "voiceless">) {
    // After a while without words Vois rests. The status line says how to go on.
    if (problem === "idle") return;
    const messages = {
      permission: t(
        "Allow the microphone in your browser to talk, or type below.",
        "Izinkan mikrofon di browser untuk bicara, atau ketik di bawah.",
      ),
      microphone: t("No microphone was found. You can type below.", "Mikrofon tidak ditemukan. Anda bisa mengetik di bawah."),
      unsupported: t("This browser can’t listen. You can type below.", "Browser ini belum bisa mendengarkan. Anda bisa mengetik di bawah."),
      busy: t(
        "Vois has talked a lot today. You can still type below.",
        "Vois sudah banyak bicara hari ini. Anda tetap bisa mengetik di bawah.",
      ),
      time: t("That was a long talk. Tap Vois to go on.", "Obrolannya sudah cukup lama. Ketuk Vois untuk lanjut."),
      error: t(
        "The conversation stopped. Tap Vois to try again, or type below.",
        "Percakapan terhenti. Ketuk Vois untuk mencoba lagi, atau ketik di bawah.",
      ),
    };
    setProblem(messages[problem]);
    if (problem !== "time") setTyping(true);
  }

  function hearWords(author: Turn["author"], text: string, more: boolean) {
    const turn = { id: nextId.current++, author, text: text.trimStart() };
    setTurns((items) => {
      const last = items.at(-1);
      if (more && last?.author === author) return [...items.slice(0, -1), { ...last, text: last.text + text }];
      return turn.text ? [...items.slice(-23), turn] : items;
    });
  }

  function append(author: Turn["author"], text: string) {
    const turn = { id: nextId.current++, author, text };
    setTurns((items) => [...items.slice(-23), turn]);
  }

  function choose(number: number) {
    const chosen = numbered.current[number - 1];
    if (!chosen) return;
    setCheckout(undefined);
    setResult((now) => now && { ...now, offers: [chosen, ...numbered.current.filter((offer) => offer !== chosen)] });
  }

  /** `aloud` answers a spoken sentence with speech, and then listens again. */
  async function submit(text: string, aloud = false) {
    const words = text.replace(WAKE, "").trim().slice(0, MAX_WORDS);
    if (!words || phase === "thinking") return speech.stop();
    if (live.say(words.slice(0, 240))) {
      setDraft("");
      setProblem("");
      append("buyer", words);
      return;
    }
    const request = ++requestId.current;
    setLastQuestion(words);
    setDraft("");
    setProblem("");
    setPhase("thinking");
    append("buyer", words);
    try {
      const answer = await api<VoisAnswer>("/api/vois/shop", {
        method: "POST",
        body: {
          message: words,
          language,
          earlier: turns.slice(-8).map((turn) => ({ author: turn.author, text: turn.text.slice(0, 400) })),
          shown: numbered.current.map((offer) => spokenChoice(offer, language).slice(0, 400)),
        },
      });
      if (request !== requestId.current) return;
      setLanguage(answer.language);
      append("vois", answer.say);
      setPhase("ready");
      if (answer.result) {
        numbered.current = answer.result.offers;
        setCheckout(undefined);
        setResult(answer.result);
      }
      if (answer.choose) choose(answer.choose);
      if (answer.checkout) void checkCheckout();
      // The next step of a checkout is on the screen, so Vois rests then.
      if (aloud) speech.say(answer.say, answer.language, answer.checkout);
    } catch (error) {
      if (request !== requestId.current) return;
      speech.stop();
      setProblem(
        error instanceof ApiError && error.status === 429
          ? t(
              "There were many searches from your connection. Try again within the hour.",
              "Sudah banyak pencarian dari koneksi Anda. Coba lagi paling lama satu jam lagi.",
            )
          : t("I couldn’t complete that search. Try again.", "Pencarian belum selesai. Silakan coba lagi."),
      );
      setDraft(words);
      setPhase("error");
    }
  }

  async function checkCheckout(signedIn = false) {
    const offer = result?.offers[0];
    if (!offer?.id || !result) return;
    if (!signedIn && (session.status !== "ready" || !session.info.account)) {
      setCheckout({ state: "signin" });
      return;
    }
    const request = requestId.current;
    setProblem("");
    setCheckout({ state: "checking" });
    try {
      const { offer: current } = await api<{ offer: VoisOffer }>("/api/vois/checkout", {
        method: "POST",
        body: { seller: offer.domain, offer: offer.id, quantity: offer.quantity, city: result.need.city },
      });
      if (request !== requestId.current) return;
      const budget = result.need.budget;
      const amount = current.total ?? current.quote?.totals.total.amount ?? current.items;
      const over = budget && (budget.currency !== current.currency || amount > budget.amount);
      setCheckout({ state: over ? "over" : samePrice(offer, current) ? "ready" : "changed", offer: current, earlier: offer });
    } catch (error) {
      if (request !== requestId.current) return;
      if (error instanceof ApiError && error.status === 401) {
        setCheckout({ state: "signin" });
        return;
      }
      setCheckout(undefined);
      setProblem(
        t(
          "The seller could not confirm this offer. Search again before checkout.",
          "Penjual belum bisa mengonfirmasi penawaran ini. Cari lagi sebelum checkout.",
        ),
      );
    }
  }

  function edit() {
    setCheckout(undefined);
    setDraft(lastQuestion);
    type();
  }

  const searching = live.phase === "searching" || phase === "thinking";
  /** Words that Vois heard and has not sent yet. */
  const hearing = speech.phase === "listening" && draft !== "";
  const phaseText =
    live.phase === "connecting" || speech.phase === "starting"
      ? t("One moment…", "Sebentar…")
      : searching
        ? t("Let me check…", "Saya cek dulu…")
        : live.phase === "speaking"
          ? t("Just talk to interrupt", "Langsung bicara untuk menyela")
          : speech.phase === "speaking"
            ? t("Tap Vois to interrupt", "Ketuk Vois untuk menyela")
            : hearing
              ? t("Sent after 5 quiet seconds. Tap Vois to send now.", "Terkirim setelah 5 detik diam. Ketuk Vois untuk kirim sekarang.")
              : talking
                ? t("I’m listening", "Saya mendengarkan")
                : turns.length
                  ? t("Tap Vois to go on talking", "Ketuk Vois untuk lanjut bicara")
                  : t("Tap Vois to talk", "Ketuk Vois untuk bicara");
  const mood = searching ? "searching" : live.phase !== "off" ? live.phase : speech.phase === "starting" ? "connecting" : speech.phase;
  const reader = chat ? t(" DeepSeek reads the words.", " Kata-katanya dibaca DeepSeek.") : "";
  const hasContent = turns.length > 0 || hearing || Boolean(result?.offers.length) || checkout !== undefined;

  return (
    <>
      {!open ? (
        <div className="fixed right-4 bottom-4 z-40 flex flex-col items-end gap-2 sm:right-8 sm:bottom-8">
          <button
            type="button"
            ref={mascot}
            aria-label={t("Talk to Vois", "Bicara dengan Vois")}
            aria-describedby={greetingId}
            data-greeting={greeting}
            className={cn(styles.launcher, "relative grid size-20 cursor-pointer place-items-center rounded-full sm:size-24")}
            onClick={show}
          >
            <span className={styles.shadow} aria-hidden="true" />
            <Image
              src="/vois.webp"
              alt=""
              width={96}
              height={96}
              unoptimized
              className={cn(styles.pet, "pointer-events-none relative size-full object-contain")}
            />
            <span id={greetingId} className={cn(styles.greeting, "px-3 py-2 text-left text-note font-medium")}>
              Hi, I’m Vois. Tap me and talk.
            </span>
          </button>
        </div>
      ) : (
        <aside
          role="dialog"
          aria-labelledby="vois-title"
          lang={language}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
          className="fixed inset-x-0 bottom-0 z-40 flex max-h-[min(88dvh,48rem)] flex-col overflow-clip rounded-stage border bg-surface shadow-panel sm:inset-x-auto sm:right-6 sm:bottom-6 sm:w-[26rem] sm:rounded-panel"
        >
          <h2 id="vois-title" ref={title} tabIndex={-1} className="sr-only">
            Vois
          </h2>
          {hasContent ? (
            <div ref={log} role="log" className="relative min-h-0 flex-1 space-y-3 overflow-y-auto bg-canvas p-4">
              {turns.map((turn, index) => (
                <p
                  key={turn.id}
                  ref={index === turns.length - 1 ? lastWords : undefined}
                  className={cn(
                    "w-fit rounded-control px-3 py-2 break-words",
                    turn.author === "buyer" ? "ml-auto bg-ink text-surface" : "bg-surface",
                  )}
                >
                  {turn.text}
                </p>
              ))}
              {hearing ? (
                <p className="ml-auto w-fit rounded-control border border-line-strong px-3 py-2 break-words text-muted">{draft}</p>
              ) : null}
              {result?.offers.length ? (
                <div ref={order}>
                  <VoisOrder
                    result={result}
                    language={language}
                    onEdit={edit}
                    onCheckout={() => void checkCheckout()}
                    onChoose={(offer) => choose(numbered.current.indexOf(offer) + 1)}
                  />
                </div>
              ) : null}
              {checkout?.state === "signin" ? (
                <section className="space-y-3 rounded-panel border bg-surface p-4">
                  <h3 className="font-semibold">{t("Sign in to XVOIS to continue", "Masuk ke XVOIS untuk melanjutkan")}</h3>
                  <p className="text-note text-muted">
                    {t(
                      "New accounts can use the same sign-in. Your order stays here.",
                      "Akun baru memakai langkah yang sama. Pesanan Anda tetap di chat ini.",
                    )}
                  </p>
                  {session.status === "ready" &&
                    (session.info.account ? (
                      <Button onClick={() => void checkCheckout(true)}>{t("Continue to review", "Lanjut meninjau")}</Button>
                    ) : (
                      <>
                        {session.info.methods.email ? (
                          <EmailCode
                            submitLabel={t("Continue", "Lanjut")}
                            onSignedIn={() => {
                              void refreshSession().catch(() => undefined);
                              void checkCheckout(true);
                            }}
                          />
                        ) : null}
                        {session.info.methods.google ? <GoogleLink next={pathname ?? "/"} /> : null}
                        {!session.info.methods.email && !session.info.methods.google ? (
                          <p className="text-note">
                            {t("Sign-in is unavailable on this deployment.", "Masuk belum tersedia di lingkungan ini.")}
                          </p>
                        ) : null}
                      </>
                    ))}
                </section>
              ) : checkout?.state === "checking" ? (
                <p role="status">{t("Checking the seller’s latest price…", "Memeriksa harga terbaru penjual…")}</p>
              ) : checkout ? (
                <Notice tone={checkout.state === "ready" ? "neutral" : "attention"} className="space-y-3">
                  <p className="font-semibold">
                    {checkout.state === "ready"
                      ? t("Review before leaving XVOIS", "Tinjau sebelum meninggalkan XVOIS")
                      : t("The offer changed", "Penawaran berubah")}
                  </p>
                  <p className="text-note">
                    {checkout.state === "ready" ? null : (
                      <>
                        {formatMoney({ amount: checkout.earlier.total ?? checkout.earlier.items, currency: checkout.earlier.currency })} →{" "}
                      </>
                    )}
                    {formatMoney({ amount: checkout.offer.total ?? checkout.offer.items, currency: checkout.offer.currency })}
                    {checkout.offer.total === null
                      ? ` · ${t("item price, final total unconfirmed", "harga barang, total akhir belum terkonfirmasi")}`
                      : null}
                  </p>
                  {checkout.state === "over" ? (
                    <>
                      <p className="text-note">
                        {t(
                          "The current offer exceeds your limit. Change your budget or pick another request.",
                          "Penawaran sekarang melewati batas. Ubah anggaran atau cari produk lain.",
                        )}
                      </p>
                      <Button onClick={edit}>{t("Edit", "Ubah")}</Button>
                    </>
                  ) : checkout.state === "changed" ? (
                    <Button onClick={() => setCheckout({ ...checkout, state: "ready" })}>
                      {t("Accept updated offer", "Setujui penawaran baru")}
                    </Button>
                  ) : (
                    <a href={saferSellerUrl(checkout.offer.handoff)} target="_blank" rel="noopener noreferrer" className={buttonVariants()}>
                      {t("Open seller checkout", "Buka checkout penjual")} <ExternalLink aria-hidden="true" className="size-4" />
                    </a>
                  )}
                </Notice>
              ) : null}
            </div>
          ) : null}
          <div className="shrink-0 px-4 py-3">
            <div className="grid grid-cols-[auto_1fr_auto] items-start">
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("Type instead", "Ketik saja")}
                aria-expanded={typing}
                onClick={() => (typing ? setTyping(false) : type())}
              >
                <Keyboard className="size-5" aria-hidden="true" />
              </Button>
              <div className="flex flex-col items-center text-center">
                <button
                  type="button"
                  data-mood={mood}
                  onClick={() => {
                    if (speech.send()) return;
                    if (talking) quiet();
                    else talk();
                  }}
                  aria-label={
                    hearing
                      ? t("Send now", "Kirim sekarang")
                      : talking
                        ? t("Stop listening", "Berhenti mendengarkan")
                        : t("Talk to Vois", "Bicara dengan Vois")
                  }
                  className={cn(
                    styles.talk,
                    "relative grid cursor-pointer place-items-center rounded-full",
                    hasContent ? "size-20" : "size-28",
                  )}
                >
                  <Image
                    src="/vois.webp"
                    alt=""
                    width={112}
                    height={112}
                    unoptimized
                    className={cn(styles.face, "pointer-events-none relative size-[86%] object-contain")}
                  />
                </button>
                <p role="status" className="mt-2 font-medium">
                  {phaseText}
                </p>
                {viaGoogle ? (
                  <p className="mt-1 text-note text-muted">
                    {t(
                      "Your voice goes to Google, so Vois can understand you.",
                      "Suara Anda dikirim ke Google agar Vois bisa memahaminya.",
                    )}
                  </p>
                ) : hasContent ? null : (
                  <p className="mt-1 text-note text-muted">
                    {t(
                      "Your browser may send your voice to its speech service.",
                      "Browser dapat mengirim suara Anda ke layanan pengenal suaranya.",
                    )}
                    {reader}
                  </p>
                )}
              </div>
              <Button variant="ghost" size="icon" aria-label={t("Close Vois", "Tutup Vois")} onClick={close}>
                <X className="size-5" aria-hidden="true" />
              </Button>
            </div>
            {problem ? (
              <p role="alert" className="mt-3 text-center text-note text-danger">
                {problem}
              </p>
            ) : null}
            {typing ? (
              <form
                className="mt-3 flex items-end gap-2"
                onSubmit={(event: FormEvent) => {
                  event.preventDefault();
                  speech.stop();
                  void submit(draft);
                }}
              >
                <Textarea
                  ref={input}
                  rows={1}
                  aria-label={t("Message Vois", "Pesan untuk Vois")}
                  placeholder={t("What do you need?", "Apa yang Anda butuhkan?")}
                  value={draft}
                  maxLength={MAX_WORDS}
                  className="min-h-11 min-w-0 resize-none py-2"
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                  onChange={(event) => {
                    speech.stop();
                    setDraft(event.target.value);
                  }}
                />
                <Button size="sm" type="submit" className="sm:h-11" disabled={!draft.trim() || phase === "thinking"}>
                  {t("Send", "Kirim")}
                </Button>
              </form>
            ) : null}
          </div>
        </aside>
      )}
    </>
  );
}
