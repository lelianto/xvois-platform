import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
import { type Browser, chromium, type WebSocketRoute } from "playwright-core";
import { expect, inject, it } from "vitest";
import type { VoisLiveEvent } from "../lib/vois-live";
import type { VoisAnswer } from "../lib/vois-shop";

const { WebSocket } = createRequire(import.meta.url)("ws") as {
  WebSocket: new (
    url: string,
    options: { origin: string },
  ) => { on(event: string, listener: (value: { message?: string }) => void): void; close(): void };
};

/** A Chrome with a microphone that hums. `--use-fake-ui-for-media-stream` answers its permission question. */
function openChrome(...args: string[]): Promise<Browser> {
  return chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chrome" }), args });
}

it("talks with the speech of the browser after one click and never opens a paid conversation", async () => {
  const browser = await openChrome();
  try {
    const page = await browser.newPage({
      baseURL: inject("baseUrl"),
      viewport: { width: 390, height: 800 },
      locale: "en-US",
      timezoneId: "Europe/London",
    });
    page.setDefaultTimeout(12_000);
    // Stands in for the microphone and the speaker, which need a person. The first sentence is a request.
    await page.addInitScript(() => {
      const heard = ["I need transactional email with a budget of Rp150.000"];
      const log = { listened: 0, spoken: [] as string[] };
      class Recognition {
        onstart?: () => void;
        onresult?: (event: object) => void;
        start() {
          log.listened += 1;
          this.onstart?.();
          const transcript = heard.shift();
          if (transcript) setTimeout(() => this.onresult?.({ results: [Object.assign([{ transcript }], { isFinal: true })] }), 300);
        }
        abort() {}
      }
      const speechSynthesis = {
        getVoices: () => [{ lang: "en-US", name: "Test", default: true }],
        cancel() {},
        speak(utterance: { text: string; onend?: () => void }) {
          log.spoken.push(utterance.text);
          setTimeout(() => utterance.onend?.(), 300);
        },
      };
      const SpeechSynthesisUtterance = class {
        constructor(readonly text: string) {}
      };
      for (const [name, value] of Object.entries({ log, SpeechRecognition: Recognition, speechSynthesis, SpeechSynthesisUtterance })) {
        Object.defineProperty(window, name === "log" ? "voisLog" : name, { value, configurable: true });
      }
    });
    const sockets: string[] = [];
    page.on("websocket", (socket) => sockets.push(socket.url()));
    await page.goto("/");
    await page.getByRole("button", { name: "Talk to Vois", exact: true }).click();
    const chat = page.getByRole("dialog", { name: "Vois" });
    await chat.getByRole("heading", { name: "Order summary" }).waitFor();
    await chat.getByText(/^My pick is .* Rp99\.000/).waitFor();
    await page.waitForFunction(() => (window as unknown as { voisLog: { listened: number } }).voisLog.listened === 2);
    await chat.getByText("I’m listening", { exact: true }).waitFor();
    const log = await page.evaluate(() => (window as unknown as { voisLog: { spoken: string[] } }).voisLog);
    expect(log.spoken).toEqual([expect.stringContaining("Rp99.000")]);
    expect(await chat.getByRole("textbox").count()).toBe(0);
    expect(sockets).toEqual([]);
  } finally {
    await browser.close();
  }
});

it("talks through Gemini Live where the browser cannot listen, and takes the buyer to the seller without typing a request", async () => {
  const browser = await openChrome("--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream");
  try {
    const page = await browser.newPage({
      baseURL: inject("baseUrl"),
      viewport: { width: 390, height: 800 },
      locale: "en-US",
      timezoneId: "Europe/London",
    });
    page.setDefaultTimeout(12_000);
    await page.addInitScript(() => {
      for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { value: undefined });
    });
    const socket = Promise.withResolvers<WebSocketRoute>();
    const started = Promise.withResolvers<unknown>();
    const sound = Promise.withResolvers<number>();
    // Stands in for Gemini Live, which needs an account. The server side has its own tests.
    await page.routeWebSocket("**/api/vois/live", (route) => {
      route.onMessage((message) => (typeof message === "string" ? started.resolve(JSON.parse(message)) : sound.resolve(message.length)));
      socket.resolve(route);
    });
    const submitted: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST") submitted.push(new URL(request.url()).pathname);
    });
    await page.goto("/");
    await page.getByRole("button", { name: "Talk to Vois", exact: true }).click();
    const chat = page.getByRole("dialog", { name: "Vois" });
    expect(await started.promise).toEqual({ type: "start", language: "en", earlier: "" });
    expect(await chat.getByRole("button").count()).toBe(3);

    const send = async (event: VoisLiveEvent) => (await socket.promise).send(JSON.stringify(event));
    await send({ type: "ready" });
    await chat.getByText("I’m listening", { exact: true }).waitFor();
    expect(await sound.promise).toBeGreaterThan(1_000);
    await send({ type: "heard", text: "I need transactional" });
    await send({ type: "heard", text: " email" });
    await chat.getByText("I need transactional email", { exact: true }).waitFor();
    expect(submitted).toEqual([]);

    const found = await page.request.post("/api/vois/shop", {
      headers: { origin: inject("baseUrl") },
      data: { message: "transactional email service with a budget of Rp150.000", language: "en" },
    });
    const { result } = (await found.json()) as VoisAnswer;
    await send({ type: "offers", result: result! });
    await chat.getByRole("heading", { name: "Order summary" }).waitFor();
    await chat.getByText("Rp99.000", { exact: true }).waitFor();
    await send({ type: "checkout" });
    await chat.getByRole("heading", { name: "Sign in to XVOIS to continue" }).waitFor();
    const unauthenticated = await page.request.post("/api/vois/checkout", {
      headers: { origin: inject("baseUrl") },
      data: { seller: "acmemail.example", offer: "offer_start", quantity: 1, city: null },
    });
    expect(unauthenticated.status()).toBe(401);
    await send({ type: "end", reason: "idle" });
    await chat.getByText("Tap Vois to go on talking", { exact: true }).waitFor();

    await page.reload();
    await chat.getByRole("heading", { name: "Order summary" }).waitFor();
    await chat.getByLabel("Email address").fill("vois-buyer@example.com");
    await chat.getByRole("button", { name: "Email me a code", exact: true }).click();
    await chat.getByText(/We sent a code to vois-buyer/).waitFor();
    const mailDir = inject("voisMailDir");
    const mails = await Promise.all(
      (await readdir(mailDir)).map(async (file) => JSON.parse(await readFile(join(mailDir, file), "utf8")) as { to: string; text: string }),
    );
    const code = /\b\d{6}\b/.exec(mails.find(({ to }) => to === "vois-buyer@example.com")?.text ?? "")?.[0];
    expect(code).toBeDefined();
    await chat.getByRole("textbox", { name: /code/i }).fill(code!);
    await chat.getByRole("button", { name: "Continue", exact: true }).click();
    await chat.getByRole("link", { name: "Open seller checkout" }).waitFor();
    expect(submitted).toEqual(["/api/auth/email/start", "/api/auth/email/verify", "/api/vois/checkout"]);
  } finally {
    await browser.close();
  }
});

it("opens the keyboard when the microphone is refused, and answers in Indonesian", async () => {
  const browser = await openChrome("--use-fake-device-for-media-stream", "--deny-permission-prompts");
  try {
    const page = await browser.newPage({ baseURL: inject("baseUrl"), viewport: { width: 1280, height: 800 }, locale: "id-ID" });
    page.setDefaultTimeout(12_000);
    await page.goto("/");
    await page.getByRole("button", { name: "Bicara dengan Vois", exact: true }).click();
    const chat = page.getByRole("dialog", { name: "Vois" });
    await chat
      .getByRole("alert")
      .getByText(/Izinkan mikrofon/)
      .waitFor();
    await chat.getByRole("textbox", { name: "Pesan untuk Vois" }).fill("Carikan layanan email transaksional, budget Rp150.000");
    await page.keyboard.press("Enter");
    await chat.getByRole("heading", { name: "Ringkasan pesanan" }).waitFor();
    await chat.getByText("Rp99.000", { exact: true }).waitFor();
  } finally {
    await browser.close();
  }
});

it("takes conversations only from its own pages", async () => {
  const url = inject("baseUrl").replace(/^http/, "ws");
  const outcome = (path: string, origin: string) =>
    new Promise<string>((done) => {
      const socket = new WebSocket(`${url}${path}`, { origin });
      socket.on("open", () => {
        socket.close();
        done("open");
      });
      socket.on("error", (error) => done(error.message ?? ""));
    });
  expect(await outcome("/api/vois/live", "https://example.com")).toContain("403");
  expect(await outcome("/api/vois/live", inject("baseUrl"))).toBe("open");
  expect(await outcome("/api/other", inject("baseUrl"))).not.toBe("open");
});
