"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { VOICE_INPUT_RATE, VOICE_OUTPUT_RATE } from "@/lib/voice";
import { VOIS_LIVE_PATH, type VoisLiveEnd, type VoisLiveEvent, type VoisLiveInput } from "@/lib/vois-live";
import type { VoisLanguage, VoisResult } from "@/lib/vois-shop";

export type LivePhase = "off" | "connecting" | "listening" | "searching" | "speaking";
export type LiveProblem = VoisLiveEnd | "permission" | "microphone" | "unsupported";

export interface LiveCallbacks {
  /** Words of one side. `more` is true when they continue what that side was just saying. */
  onWords(author: "buyer" | "vois", text: string, more: boolean): void;
  onResult(result: VoisResult): void;
  onChoose(number: number): void;
  onCheckout(): void;
  onProblem(problem: LiveProblem): void;
}

interface Call {
  capture: AudioContext;
  output: AudioContext;
  socket?: WebSocket;
  stream?: MediaStream;
  ready: boolean;
  /** Small pieces of the microphone, sent together about 25 times a second. */
  pieces: Uint8Array[];
  size: number;
  playing: Set<AudioBufferSourceNode>;
  playUntil: number;
  author?: "buyer" | "vois";
}

const SEND_BYTES = (VOICE_INPUT_RATE * 2) / 25;

function join(pieces: Uint8Array[], size: number) {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.length;
  }
  return bytes;
}

function release(call: Call) {
  for (const track of call.stream?.getTracks() ?? []) track.stop();
  call.socket?.close();
  void call.capture.close().catch(() => undefined);
  void call.output.close().catch(() => undefined);
}

function silence(call: Call) {
  for (const source of call.playing) {
    source.onended = null;
    source.stop();
  }
  call.playing.clear();
  call.playUntil = 0;
}

/** One spoken conversation with Vois. The microphone stays open until it ends, so the buyer can speak at any time. */
export function useVoisLive(callbacks: LiveCallbacks) {
  const latest = useRef(callbacks);
  const active = useRef<Call | null>(null);
  const [phase, setPhase] = useState<LivePhase>("off");

  useEffect(() => {
    latest.current = callbacks;
  }, [callbacks]);

  const stop = useCallback((problem?: LiveProblem) => {
    const call = active.current;
    if (!call) return;
    active.current = null;
    release(call);
    setPhase("off");
    if (problem) latest.current.onProblem(problem);
  }, []);

  useEffect(() => {
    const leave = () => stop();
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      stop();
    };
  }, [stop]);

  function play(call: Call, data: ArrayBuffer) {
    const pcm = new DataView(data);
    const samples = Math.floor(data.byteLength / 2);
    if (samples === 0) return;
    const buffer = call.output.createBuffer(1, samples, VOICE_OUTPUT_RATE);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < samples; index += 1) channel[index] = pcm.getInt16(index * 2, true) / 32768;
    const source = call.output.createBufferSource();
    source.buffer = buffer;
    source.connect(call.output.destination);
    // A short head start hides small gaps between pieces.
    const at = Math.max(call.playUntil, call.output.currentTime + 0.06);
    call.playUntil = at + buffer.duration;
    call.playing.add(source);
    source.onended = () => {
      call.playing.delete(source);
      if (active.current === call && call.playing.size === 0) setPhase((now) => (now === "speaking" ? "listening" : now));
    };
    source.start(at);
    setPhase("speaking");
  }

  function receive(call: Call, event: VoisLiveEvent) {
    const on = latest.current;
    switch (event.type) {
      case "ready":
        call.ready = true;
        return setPhase("listening");
      case "heard":
      case "said": {
        const author = event.type === "heard" ? "buyer" : "vois";
        on.onWords(author, event.text, call.author === author);
        call.author = author;
        return;
      }
      case "interrupted":
        silence(call);
        call.author = undefined;
        return setPhase("listening");
      case "turn":
        if (call.author === "vois") call.author = undefined;
        return;
      case "searching":
        return setPhase("searching");
      case "offers":
        setPhase((now) => (now === "searching" ? "listening" : now));
        return on.onResult(event.result);
      case "choose":
        return on.onChoose(event.number);
      case "checkout":
        return on.onCheckout();
      case "end":
        return stop(event.reason);
    }
  }

  /** Call it from a click. Browsers only play sound and ask for the microphone cleanly after one. */
  async function start(language: VoisLanguage, earlier: string) {
    if (active.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
      latest.current.onProblem("unsupported");
      return;
    }
    const call: Call = {
      capture: new AudioContext({ sampleRate: VOICE_INPUT_RATE }),
      output: new AudioContext({ sampleRate: VOICE_OUTPUT_RATE }),
      ready: false,
      pieces: [],
      size: 0,
      playing: new Set(),
      playUntil: 0,
    };
    active.current = call;
    setPhase("connecting");
    try {
      void call.output.resume();
      void call.capture.resume();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      call.stream = stream;
      if (active.current !== call) return release(call);
      await call.capture.audioWorklet.addModule("/voice-capture.js");
      if (active.current !== call) return;

      // Opened after the permission, so nobody pays for a conversation while the browser still asks.
      const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}${VOIS_LIVE_PATH}`);
      socket.binaryType = "arraybuffer";
      call.socket = socket;
      const send = (input: VoisLiveInput) => socket.send(JSON.stringify(input));
      socket.onopen = () => send({ type: "start", language, earlier: earlier.slice(-2_000) });
      socket.onclose = () => {
        if (active.current === call) stop("error");
      };
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => {
        if (active.current !== call) return;
        if (typeof data === "string") receive(call, JSON.parse(data) as VoisLiveEvent);
        else play(call, data);
      };

      const worklet = new AudioWorkletNode(call.capture, "xvois-capture");
      worklet.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
        if (!call.ready || socket.readyState !== WebSocket.OPEN) return;
        call.pieces.push(new Uint8Array(data));
        call.size += data.byteLength;
        if (call.size < SEND_BYTES) return;
        socket.send(join(call.pieces, call.size));
        call.pieces = [];
        call.size = 0;
      };
      call.capture.createMediaStreamSource(stream).connect(worklet).connect(call.capture.destination);
      stream.getAudioTracks()[0]?.addEventListener("ended", () => {
        if (active.current === call) stop("microphone");
      });
    } catch (error) {
      if (active.current !== call) return;
      const name = error instanceof DOMException ? error.name : "";
      stop(name === "NotAllowedError" ? "permission" : name === "NotFoundError" || name === "NotReadableError" ? "microphone" : "error");
    }
  }

  return {
    phase,
    start,
    stop: () => stop(),
    /** Sends typed words into the conversation. False when there is none, so the caller can search another way. */
    say(text: string): boolean {
      const call = active.current;
      if (!call?.ready || call.socket?.readyState !== WebSocket.OPEN) return false;
      silence(call);
      call.author = undefined;
      call.socket.send(JSON.stringify({ type: "text", text } satisfies VoisLiveInput));
      return true;
    },
  };
}
