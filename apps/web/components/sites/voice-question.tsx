"use client";

import type { Answer } from "@xvois/onboarding/contract";
import { Mic } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { VOICE_INPUT_RATE, VOICE_OUTPUT_RATE, VOICE_SECONDS } from "@/lib/voice";

export type VoiceResponse = { question: string; answer: Answer; audio: string };
export type SendVoice = (pcm: string, signal: AbortSignal) => Promise<VoiceResponse>;
type Phase = "idle" | "permission" | "recording" | "ready" | "waiting" | "playing";

interface Recording {
  controller: AbortController;
  context: AudioContext;
  stream?: MediaStream;
  worklet?: AudioWorkletNode;
  timer?: number;
  bytes: Uint8Array[];
  size: number;
  sent?: true;
}

function releaseMicrophone(recording: Recording) {
  window.clearTimeout(recording.timer);
  recording.worklet?.port.close();
  recording.worklet?.disconnect();
  recording.worklet = undefined;
  for (const track of recording.stream?.getTracks() ?? []) track.stop();
}

function close(recording: Recording) {
  recording.controller.abort();
  releaseMicrophone(recording);
  void recording.context.close().catch(() => undefined);
}

function play(context: AudioContext, encoded: string, onEnded: () => void) {
  const data = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  const pcm = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const output = context.createBuffer(1, data.byteLength / 2, VOICE_OUTPUT_RATE);
  const channel = output.getChannelData(0);
  for (let index = 0; index < channel.length; index += 1) channel[index] = pcm.getInt16(index * 2, true) / 32768;
  const source = context.createBufferSource();
  source.buffer = output;
  source.connect(context.destination);
  source.onended = onEnded;
  source.start();
}

export function VoiceQuestion({
  send,
  onAnswer,
  disabled,
  children,
}: {
  send: SendVoice;
  onAnswer: (result: VoiceResponse) => void;
  disabled: boolean;
  children: (microphone: ReactNode) => ReactNode;
}) {
  const statusId = useId();
  const active = useRef<Recording | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [problem, setProblem] = useState("");

  useEffect(
    () => () => {
      if (active.current) close(active.current);
      active.current = null;
    },
    [],
  );

  function stop() {
    const recording = active.current;
    active.current = null;
    if (recording) close(recording);
    setPhase("idle");
  }

  async function sendRecording(recording: Recording) {
    if (active.current !== recording || recording.sent || recording.controller.signal.aborted) return;
    recording.sent = true;
    releaseMicrophone(recording);
    setPhase("waiting");
    const bytes = new Uint8Array(recording.size);
    let offset = 0;
    for (const chunk of recording.bytes) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    try {
      if (!bytes.length) throw new Error("No audio was captured");
      let binary = "";
      for (let index = 0; index < bytes.length; index += 8192) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
      }
      const reply = await send(btoa(binary), recording.controller.signal);
      if (active.current !== recording) return;
      onAnswer(reply);
      play(recording.context, reply.audio, () => {
        if (active.current === recording) stop();
      });
      setPhase("playing");
    } catch {
      if (active.current !== recording) return;
      stop();
      setProblem("Voice could not finish. You can try again or type your question.");
    }
  }

  async function record() {
    if (active.current || disabled) return;
    setProblem("");
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
      setProblem("Microphone access is unavailable. You can type your question.");
      return;
    }
    let recording: Recording | undefined;
    try {
      const context = new AudioContext({ sampleRate: VOICE_INPUT_RATE });
      recording = { context, controller: new AbortController(), bytes: [], size: 0 };
      const current = recording;
      active.current = current;
      setPhase("permission");
      await context.resume();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } });
      if (active.current !== current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      current.stream = stream;
      await context.audioWorklet.addModule("/voice-capture.js");
      if (active.current !== current) return;
      const worklet = new AudioWorkletNode(context, "xvois-capture");
      current.worklet = worklet;
      worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        const remaining = VOICE_SECONDS * VOICE_INPUT_RATE * 2 - current.size;
        if (remaining <= 0) return;
        const bytes = new Uint8Array(data, 0, Math.min(remaining, data.byteLength));
        current.size += bytes.length;
        current.bytes.push(bytes);
      };
      context.createMediaStreamSource(stream).connect(worklet).connect(context.destination);
      current.timer = window.setTimeout(() => {
        releaseMicrophone(current);
        setPhase("ready");
      }, VOICE_SECONDS * 1000);
      setPhase("recording");
    } catch (error) {
      if (recording && active.current !== recording) return;
      stop();
      setProblem(
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "Microphone access was denied. You can type your question."
          : "Voice is unavailable. You can type your question.",
      );
    }
  }

  return (
    <>
      {children(
        <Button
          variant="ghost"
          size="icon"
          className={cn("absolute inset-y-0 right-0 rounded-control sm:size-11", phase === "recording" && "bg-teal-tint text-teal-ink")}
          disabled={disabled || phase !== "idle"}
          aria-label="Use microphone"
          aria-describedby={statusId}
          onClick={() => void record()}
        >
          <Mic aria-hidden="true" className="size-4" />
        </Button>,
      )}
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {phase === "idle" ? null : phase === "recording" || phase === "ready" ? (
          <>
            <Button
              variant="secondary"
              onClick={() => {
                if (active.current) void sendRecording(active.current);
              }}
            >
              Send voice question
            </Button>
            <Button variant="ghost" onClick={stop}>
              Cancel recording
            </Button>
          </>
        ) : (
          <Button variant="secondary" onClick={stop}>
            Stop voice
          </Button>
        )}
        <p id={statusId} className="text-note text-muted" role="status">
          {problem ||
            {
              idle: "Voice is sent to Google Cloud when you send the recording.",
              permission: "Waiting for microphone access…",
              recording: "Recording…",
              ready: "Recording ready to send.",
              waiting: "Getting the seller’s answer…",
              playing: "Playing answer…",
            }[phase]}
        </p>
      </div>
    </>
  );
}
