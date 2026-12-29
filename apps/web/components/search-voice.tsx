"use client";

import { Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { SearchVoiceLanguage } from "@/lib/search-transcript";

interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function SearchVoice({
  onTranscript,
  disabled,
  language,
}: {
  onTranscript: (text: string) => void;
  disabled: boolean;
  language: SearchVoiceLanguage;
}) {
  const [recording, setRecording] = useState(false);
  const [status, setStatus] = useState("");
  const active = useRef<Recognition | null>(null);
  const timer = useRef(0);
  const languageName = language === "id-ID" ? "Indonesian" : "English";

  useEffect(() => {
    return () => {
      window.clearTimeout(timer.current);
      const recognition = active.current;
      active.current = null;
      recognition?.abort();
    };
  }, []);

  function record() {
    if (active.current) {
      active.current.stop();
      setStatus("Transcribing…");
      return;
    }
    const browser = window as SpeechWindow;
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Recognition) {
      setStatus("Voice typing is unavailable in this browser. You can type your search.");
      return;
    }
    const recognition = new Recognition();
    active.current = recognition;
    recognition.lang = language;
    recognition.interimResults = false;
    let heard = false;
    let failed = false;
    function finish() {
      active.current = null;
      window.clearTimeout(timer.current);
      setRecording(false);
    }
    recognition.onresult = (event) => {
      if (active.current !== recognition) return;
      const transcript = event.results[0]?.[0]?.transcript.trim();
      if (!transcript) return;
      heard = true;
      onTranscript(transcript);
      setStatus("Review the words and budget, then press Search.");
    };
    recognition.onerror = ({ error }) => {
      if (active.current !== recognition) return;
      failed = true;
      setStatus(
        error === "not-allowed" || error === "service-not-allowed"
          ? "Microphone access is unavailable. Check your browser permissions or type your search."
          : "Voice typing did not finish. Try again or type your search.",
      );
    };
    recognition.onend = () => {
      if (active.current !== recognition) return;
      finish();
      if (!heard && !failed) setStatus("No speech detected. Try again or type your search.");
    };
    try {
      recognition.start();
      setRecording(true);
      setStatus(`Listening in ${languageName}…`);
      timer.current = window.setTimeout(() => {
        if (active.current !== recognition) return;
        finish();
        recognition.abort();
        if (!heard) setStatus("Voice typing timed out. Try again or type your search.");
      }, 20_000);
    } catch {
      finish();
      setStatus("Voice typing could not start. Try again or type your search.");
    }
  }

  return (
    <div>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={record}
        disabled={(disabled && !recording) || status === "Transcribing…"}
        aria-describedby="voice-help"
      >
        {recording ? <Square aria-hidden="true" className="size-4" /> : <Mic aria-hidden="true" className="size-4" />}
        {recording ? "Stop voice" : "Use voice"}
      </Button>
      <p id="voice-help" className="mt-2 text-note text-muted">
        Speak {languageName}. Your browser may send audio to its speech service.
      </p>
      <p role="status" className={status ? "mt-2 text-note text-muted" : "sr-only"}>
        {status}
      </p>
    </div>
  );
}
