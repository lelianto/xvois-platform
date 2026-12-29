"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { VoisLanguage } from "@/lib/vois-shop";

export type SpeechPhase = "off" | "starting" | "listening" | "thinking" | "speaking";
/** `unsupported`, `voiceless` and `error` are about this browser, so another way to talk may still work. */
export type SpeechProblem = "unsupported" | "voiceless" | "permission" | "microphone" | "error";
type SpeechResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };

interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: ArrayLike<SpeechResult> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

/** Browsers stop to listen after a few silent seconds. Vois listens again until this much time went by. */
const QUIET_MS = 20_000;
/** What the buyer says is sent once they were quiet for this long. */
export const PAUSE_MS = 5_000;
const VOICES_MS = 2_500;

function recognizer() {
  const speech = window as Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  return speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
}

function voiceFor(language: VoisLanguage) {
  if (!("speechSynthesis" in window)) return undefined;
  // Android writes `id_ID`, and older versions use the former code `in`.
  const voices = speechSynthesis.getVoices().filter(
    ({ lang }) =>
      lang
        .toLowerCase()
        .replace(/^in(?=[-_]|$)/, "id")
        .split(/[-_]/)[0] === language,
  );
  return (
    voices.find((option) => /natural|neural|premium|enhanced/i.test(option.name)) ?? voices.find((option) => option.default) ?? voices[0]
  );
}

/** Chrome adds its online voices a while after the page opened, so a missing voice gets some time to appear. */
async function hasVoice(language: VoisLanguage): Promise<boolean> {
  const until = Date.now() + VOICES_MS;
  while (!voiceFor(language) && Date.now() < until) await new Promise((done) => setTimeout(done, 100));
  return voiceFor(language) !== undefined;
}

/** A conversation with the speech of the browser itself: it hears one sentence, waits for the answer, reads it and listens again. */
export function useBrowserSpeech(callbacks: {
  onDraft: (text: string) => void;
  onMessage: (text: string) => void;
  onProblem: (problem: SpeechProblem) => void;
}) {
  const latest = useRef(callbacks);
  const active = useRef<Recognition | null>(null);
  /** Kept here, because Chrome forgets an utterance that nothing refers to and then never says that it ended. */
  const reading = useRef<SpeechSynthesisUtterance | null>(null);
  const [phase, setPhase] = useState<SpeechPhase>("off");
  const on = useRef(false);
  const starts = useRef(0);
  /** What the buyer said so far. It outlives one recognition, because browsers end those sooner than the pause. */
  const words = useRef("");
  const pause = useRef<number | undefined>(undefined);

  useEffect(() => {
    latest.current = callbacks;
  }, [callbacks]);

  const deafen = useCallback(() => {
    const recognition = active.current;
    active.current = null;
    recognition?.abort();
  }, []);

  const stop = useCallback(() => {
    on.current = false;
    starts.current += 1;
    words.current = "";
    window.clearTimeout(pause.current);
    deafen();
    reading.current = null;
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    setPhase("off");
  }, [deafen]);

  useEffect(() => {
    // Makes the browser load its voices, so they are known at the first click.
    if ("speechSynthesis" in window) speechSynthesis.getVoices();
    return stop;
  }, [stop]);

  /** Passes on what was said. False when nothing was. */
  function send(): boolean {
    const text = words.current;
    if (!text) return false;
    words.current = "";
    window.clearTimeout(pause.current);
    deafen();
    setPhase("thinking");
    latest.current.onMessage(text);
    return true;
  }

  function listen(language: VoisLanguage, until: number) {
    const Speech = recognizer();
    const fail = (problem: SpeechProblem) => {
      stop();
      latest.current.onProblem(problem);
    };
    if (!Speech) return fail("unsupported");
    const recognition = new Speech();
    const began = Date.now();
    const before = words.current;
    active.current = recognition;
    recognition.lang = language === "id" ? "id-ID" : "en-US";
    recognition.interimResults = true;
    // Android repeats earlier words in this mode.
    recognition.continuous = !/android/i.test(navigator.userAgent);
    recognition.onstart = () => {
      if (active.current === recognition) setPhase("listening");
    };
    recognition.onresult = ({ results }) => {
      if (active.current !== recognition) return;
      const heard = Array.from(results).map((result) => result[0]?.transcript.trim() ?? "");
      words.current = [before, ...heard].filter(Boolean).join(" ");
      latest.current.onDraft(words.current);
      window.clearTimeout(pause.current);
      pause.current = window.setTimeout(send, PAUSE_MS);
    };
    recognition.onerror = ({ error }) => {
      // Silence is not a problem, and words that were already heard are still sent. What follows is up to `onend`.
      if (active.current !== recognition || words.current || error === "no-speech" || error === "aborted") return;
      fail(error === "not-allowed" ? "permission" : error === "audio-capture" ? "microphone" : "error");
    };
    recognition.onend = () => {
      if (active.current !== recognition) return;
      active.current = null;
      // One that ends at once would only end again. Words that wait are sent after the pause all the same.
      if (Date.now() - began > 1_000 && (words.current || Date.now() < until)) listen(language, until);
      else if (!words.current) stop();
    };
    try {
      recognition.start();
    } catch {
      if (!words.current) fail("error");
    }
  }

  return {
    phase,
    /**
     * Call it from a click, so the browser may ask for the microphone and play sound. With `needsVoice` a browser that
     * cannot speak the language is a problem. Without it, the text on the screen is enough.
     */
    async start(language: VoisLanguage, needsVoice: boolean) {
      stop();
      const mine = starts.current;
      on.current = true;
      setPhase("starting");
      if (needsVoice && recognizer() && !voiceFor(language) && !(await hasVoice(language))) {
        if (mine !== starts.current) return;
        stop();
        return latest.current.onProblem("voiceless");
      }
      if (mine === starts.current) listen(language, Date.now() + QUIET_MS);
    },
    stop,
    send,
    /** Reads an answer and then listens again, or rests with `last`. Does nothing once the buyer stopped the conversation. */
    say(text: string, language: VoisLanguage, last = false) {
      if (!on.current) return;
      const next = () => (last ? stop() : listen(language, Date.now() + QUIET_MS));
      const voice = voiceFor(language);
      if (!voice) return next();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = voice.lang;
      utterance.voice = voice;
      const done = () => {
        window.clearTimeout(limit);
        if (reading.current !== utterance) return;
        reading.current = null;
        next();
      };
      // Some voices never report their end.
      const limit = window.setTimeout(
        () => {
          speechSynthesis.cancel();
          done();
        },
        5_000 + text.length * 150,
      );
      utterance.onend = done;
      utterance.onerror = done;
      reading.current = utterance;
      setPhase("speaking");
      speechSynthesis.speak(utterance);
    },
  };
}
