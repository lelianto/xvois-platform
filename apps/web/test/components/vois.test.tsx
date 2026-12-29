// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Vois } from "@/components/vois";
import { fakeApi, refusal } from "./fake-api";

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

class Recognition {
  static last?: Recognition;
  lang = "";
  onstart?: () => void;
  onresult?: (event: object) => void;
  onerror?: (event: { error: string }) => void;
  onend?: () => void;
  start() {
    Recognition.last = this;
    this.onstart?.();
  }
  abort() {
    this.onend?.();
  }
  hear(transcript: string, isFinal: boolean) {
    act(() => this.onresult?.({ results: [Object.assign([{ transcript }], { isFinal })] }));
  }
}

beforeEach(() => {
  sessionStorage.clear();
  const zone = Intl.DateTimeFormat().resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...zone, timeZone: "Europe/London" });
  Recognition.last = undefined;
  vi.stubGlobal("requestAnimationFrame", (work: () => void) => window.setTimeout(work, 0));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Speech output that ends when the test says so. */
function fakeVoice(...languages: string[]) {
  const spoken: Array<{ text: string; lang: string; onend?: () => void }> = [];
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      lang = "";
      constructor(readonly text: string) {}
    },
  );
  vi.stubGlobal("speechSynthesis", {
    getVoices: () => languages.map((lang) => ({ lang, name: lang, default: false })),
    speak: (utterance: (typeof spoken)[number]) => void spoken.push(utterance),
    cancel: vi.fn(),
  });
  return { spoken, finish: () => act(() => spoken.at(-1)?.onend?.()) };
}

const session = { "GET /api/auth/session": { account: null, methods: {} } };

it("hears a sentence, reads the answer aloud and listens again in the language of the answer", async () => {
  vi.stubGlobal("SpeechRecognition", Recognition);
  const voice = fakeVoice("en-US", "id_ID");
  const calls = fakeApi({ ...session, "POST /api/vois/shop": { language: "id", say: "Mau cari apa?" } });
  render(<Vois live chat />);
  fireEvent.click(screen.getByRole("button", { name: "Talk to Vois" }));
  await screen.findByText("I’m listening");
  expect(screen.queryByRole("textbox")).toBeNull();
  const first = Recognition.last;
  first?.hear("speak", false);
  expect(calls.sent("POST /api/vois/shop")).toEqual([]);
  first?.hear("Hello,", true);
  first?.hear("Hello, speak Indonesian", true);
  await screen.findByText("Ketuk Vois untuk menyela", undefined, { timeout: 7_000 });
  expect(calls.sent("POST /api/vois/shop")).toMatchObject([{ message: "Hello, speak Indonesian" }]);
  expect(voice.spoken).toMatchObject([{ text: "Mau cari apa?", lang: "id_ID" }]);
  expect(Recognition.last).toBe(first);
  voice.finish();
  await screen.findByText("Saya mendengarkan");
  expect(Recognition.last?.lang).toBe("id-ID");
});

it("sends what it heard after five quiet seconds, also when the browser ends sooner, or at once on a tap", async () => {
  vi.stubGlobal("SpeechRecognition", Recognition);
  const voice = fakeVoice("en-US");
  const calls = fakeApi({ ...session, "POST /api/vois/shop": { language: "en", say: "What is it for?" } });
  const sent = () => calls.sent("POST /api/vois/shop");
  render(<Vois live={false} chat />);
  fireEvent.click(screen.getByRole("button", { name: "Talk to Vois" }));
  await screen.findByText("I’m listening");
  vi.useFakeTimers();
  try {
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const first = Recognition.last;
    first?.hear("find five", true);
    await pass(3_000);
    act(() => first?.onend?.());
    expect(Recognition.last).not.toBe(first);
    Recognition.last?.hear("email services", true);
    await pass(4_900);
    expect(sent()).toEqual([]);
    await pass(200);
    expect(sent()).toMatchObject([{ message: "find five email services" }]);
    voice.finish();
    Recognition.last?.hear("receipts", true);
    fireEvent.click(screen.getByRole("button", { name: "Send now" }));
    await pass(0);
    expect(sent()).toHaveLength(2);
    expect(sent()[1]).toMatchObject({ message: "receipts" });
  } finally {
    vi.useRealTimers();
  }
}, 15_000);

it("waits for a voice that loads late instead of opening a paid conversation", async () => {
  vi.stubGlobal("SpeechRecognition", Recognition);
  const languages = ["de-DE"];
  fakeVoice();
  vi.stubGlobal("speechSynthesis", { getVoices: () => languages.map((lang) => ({ lang, name: lang })), cancel: vi.fn() });
  const socket = vi.fn();
  vi.stubGlobal("WebSocket", socket);
  fakeApi(session);
  render(<Vois live chat />);
  fireEvent.click(screen.getByRole("button", { name: "Talk to Vois" }));
  await screen.findByText("One moment…");
  expect(Recognition.last).toBeUndefined();
  languages.push("en-US");
  await screen.findByText("I’m listening");
  expect(socket).not.toHaveBeenCalled();
});

it("stays silent after the buyer closed it", async () => {
  vi.stubGlobal("SpeechRecognition", Recognition);
  const voice = fakeVoice("en-US");
  const answer = Promise.withResolvers<object>();
  const calls = fakeApi({ ...session, "POST /api/vois/shop": () => answer.promise });
  render(<Vois live={false} chat />);
  fireEvent.click(screen.getByRole("button", { name: "Talk to Vois" }));
  await screen.findByText("I’m listening");
  const heard = Recognition.last;
  heard?.hear("hello", true);
  await waitFor(() => expect(calls.sent("POST /api/vois/shop")).toHaveLength(1), { timeout: 7_000 });
  fireEvent.click(screen.getByRole("button", { name: "Close Vois" }));
  answer.resolve({ language: "en", say: "What do you need?" });
  await act(async () => new Promise((done) => setTimeout(done, 20)));
  expect(voice.spoken).toEqual([]);
  expect(Recognition.last).toBe(heard);
});

it("starts in Indonesian for a buyer in Indonesia with an English browser", async () => {
  vi.stubGlobal("SpeechRecognition", Recognition);
  const zone = Intl.DateTimeFormat().resolvedOptions();
  vi.mocked(Intl.DateTimeFormat.prototype.resolvedOptions).mockReturnValue({ ...zone, timeZone: "Asia/Jakarta" });
  fakeApi(session);
  render(<Vois live={false} chat={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Bicara dengan Vois" }));
  await screen.findByText("Saya mendengarkan");
  expect(Recognition.last?.lang).toBe("id-ID");
});

it("offers the keyboard when the browser cannot listen", async () => {
  fakeApi(session);
  render(<Vois live={false} chat={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Talk to Vois" }));
  expect((await screen.findByRole("alert")).textContent).toContain("can’t listen");
  await waitFor(() => expect(screen.getByRole("textbox", { name: "Message Vois" })).toBeDefined());
});

it("says that the limit was reached instead of asking to try again at once", async () => {
  fakeApi({ ...session, "POST /api/vois/shop": refusal(429, "RATE_LIMITED", "Try Vois again later.") });
  render(<Vois live={false} chat />);
  fireEvent.click(screen.getByRole("button", { name: "Talk to Vois" }));
  const field = await screen.findByRole("textbox");
  fireEvent.change(field, { target: { value: "email" } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByText(/many searches from your connection/)).toBeTruthy();
});
