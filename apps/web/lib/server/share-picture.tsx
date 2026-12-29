import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { ImageResponse } from "next/og";
import type { ReactElement } from "react";
import sharp from "sharp";

/**
 * The picture that chats and social sites show for a link. It is the ribbon of the logo: a question comes in from the left, the
 * ribbon folds, and the answer leaves on the right. The still picture is complete. The moving one starts and ends with it.
 */
export interface ShareCard {
  /** What the link is about, on the left below the question. */
  name: string;
  /** Under the name, such as the domain of an agent. */
  detail?: string;
  /** Under the logo, such as the day on which the prices were valid. */
  date?: string;
  /** At least one. The picture shows the first, and the moving one goes through all. */
  answers: ReadonlyArray<ShareAnswer>;
}
export interface ShareAnswer {
  question: string;
  answer: string;
  note?: string;
}

export const SHARE_SIZE = { width: 1200, height: 630 } as const;
/** Smaller, so it loads quickly in a chat. */
const MOTION_SIZE = { width: 800, height: 420 } as const;

/** The colours of globals.css and of the logo. A picture cannot read the style sheet. */
const COLOUR = { stage: "#e5eff8", ink: "#10252b", muted: "#536167", front: "#0f4b55", back: "#05e6d0", light: "#b9fff5", surface: "#ffffff" };

const { width: WIDTH, height: HEIGHT } = SHARE_SIZE;
const BAND = 190;
const TOP = 40;
const LOW = HEIGHT - TOP - BAND;
/** The ribbon turns by 45 degrees, as in the logo, so its crease leans by half of that. */
const LEAN = BAND * Math.tan(Math.PI / 8);
const CREASE = WIDTH / 2 + (LOW - TOP) / 2 - LEAN / 2;
const SLANT = BAND * Math.SQRT2;
const EDGE = 56;

type Point = readonly [number, number];
const path = (points: readonly Point[]) => `M${points.map((point) => point.join(" ")).join("L")}Z`;
const turned = ([x, y]: Point): Point => [WIDTH - x, HEIGHT - y];
const QUESTION_BAND: readonly Point[] = [
  [0, TOP],
  [CREASE, TOP],
  [CREASE + LEAN, TOP + BAND],
  [0, TOP + BAND],
];
const ANSWER_BAND = QUESTION_BAND.map(turned);
/** Where the right edge of the back of the ribbon is, at a height. */
const slope = (y: number) => CREASE + LEAN - (y - TOP - BAND);
const backBetween = (from: number, to: number): readonly Point[] => [
  [slope(from) - SLANT, from],
  [slope(from), from],
  [slope(to), to],
  [slope(to) - SLANT, to],
];

/** This app runs in its own folder, and the tests run in the root of the repository. npm puts a package in either place. */
const FOLDERS = [".", "../..", "apps/web"];
async function fileOf(path: string): Promise<Buffer> {
  for (const folder of FOLDERS) {
    try {
      return await readFile(resolve(process.cwd(), folder, path));
    } catch {
      // Not in this folder.
    }
  }
  throw new Error(`${path} is missing.`);
}
const fontFile = (family: string, name: string) => fileOf(`node_modules/@fontsource/${family}/files/${name}-normal.woff`);

async function readParts() {
  const [latin, extended, vietnamese, wordmark, symbol] = await Promise.all([
    fontFile("mona-sans", "mona-sans-latin-500"),
    fontFile("mona-sans", "mona-sans-latin-ext-500"),
    fontFile("mona-sans", "mona-sans-vietnamese-500"),
    fontFile("poppins", "poppins-latin-600"),
    fileOf("public/brand/xvois-symbol.webp"),
  ]);
  const font = (name: string, data: Buffer) => ({ name, data, weight: 500 as const, style: "normal" as const });
  return {
    fonts: [font("Mona", latin), font("Mona Extended", extended), font("Mona Vietnamese", vietnamese), font("Wordmark", wordmark)],
    symbol: `data:image/png;base64,${(await sharp(symbol).resize(264).png().toBuffer()).toString("base64")}`,
  };
}
let parts: ReturnType<typeof readParts> | undefined;
function getParts() {
  parts ??= readParts().catch((error: unknown) => {
    parts = undefined;
    throw error;
  });
  return parts;
}

const TEXT = { fontFamily: "Mona, Mona Extended, Mona Vietnamese", fontWeight: 500, letterSpacing: "-0.03em" };
/** The largest size at which a text of this length fits. A letter of Mona Sans is about 0.56 of its size wide. */
const sizeFor = (text: string, room: number, largest: number, smallest: number) =>
  Math.max(smallest, Math.min(largest, Math.floor(room / (text.length * 0.56))));

async function draw(element: ReactElement, height: number = HEIGHT): Promise<Buffer> {
  const { fonts } = await getParts();
  return Buffer.from(await new ImageResponse(element, { width: WIDTH, height, fonts }).arrayBuffer());
}

/** Everything but the words on the ribbon. The two bands are holes, so words can pass behind their folds. */
async function drawCover({ name, detail, date }: ShareCard): Promise<Buffer> {
  const { symbol } = await getParts();
  const longest = Math.max(...name.split(" ").map((word) => word.length));
  const size = Math.min(name.length > 60 ? 34 : name.length > 26 ? 42 : 54, Math.max(26, Math.floor(330 / (longest * 0.58))));
  return draw(
    <div style={{ ...TEXT, display: "flex", width: "100%", height: "100%", position: "relative", color: COLOUR.ink }}>
      <svg width={WIDTH} height={HEIGHT} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} style={{ position: "absolute", left: 0, top: 0 }}>
        <path
          fillRule="evenodd"
          fill={COLOUR.stage}
          d={`M0 0H${WIDTH}V${HEIGHT}H0Z${path(QUESTION_BAND)}${path(ANSWER_BAND)}${path(backBetween(TOP + BAND, LOW))}`}
        />
        <path fill={COLOUR.back} d={path(backBetween(TOP + BAND, LOW))} />
      </svg>
      <div style={{ position: "absolute", left: EDGE, top: 262, width: 340, display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: size, lineHeight: 1.08, lineClamp: 4, display: "block", wordBreak: "break-word" }}>{name}</div>
        {detail ? (
          <div
            style={{
              width: 316,
              fontSize: 25,
              lineHeight: 1.25,
              marginTop: 16,
              color: COLOUR.muted,
              letterSpacing: "-0.01em",
              wordBreak: "break-all",
              display: "block",
              lineClamp: 3,
            }}
          >
            {detail}
          </div>
        ) : null}
      </div>
      <div style={{ position: "absolute", right: EDGE, top: 62, display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
        <img src={symbol} width={132} height={88} alt="" />
        <div style={{ display: "flex", marginTop: 14, fontFamily: "Wordmark", fontSize: 44, letterSpacing: "-0.02em", color: COLOUR.front }}>
          xvois
        </div>
        {date ? (
          <div style={{ marginTop: 112, fontSize: 25, letterSpacing: "-0.01em", color: COLOUR.muted }}>{date}</div>
        ) : null}
      </div>
    </div>,
  );
}

/** One line when it is short, or else two that are about as long. Nothing is cut off. */
export function linesOf(text: string): string[] {
  if (text.length <= 17) return [text];
  const words = text.split(" ");
  const ways = words.slice(1).map((_, index) => [words.slice(0, index + 1).join(" "), words.slice(index + 1).join(" ")]);
  const longest = (lines: string[]) => Math.max(...lines.map((line) => line.length));
  return ways.reduce((best, way) => (longest(way) < longest(best) ? way : best), ways[0] ?? [text]);
}

const drawQuestion = (text: string) => {
  const lines = linesOf(text);
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best), "");
  return draw(
    <div
      style={{
        ...TEXT,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        height: "100%",
        paddingLeft: EDGE,
        color: COLOUR.surface,
        fontSize: sizeFor(longest, CREASE - EDGE, 72, 20),
        lineHeight: 1.08,
        whiteSpace: "nowrap",
      }}
    >
      {lines.map((line) => (
        <div key={line}>{line}</div>
      ))}
    </div>,
    BAND,
  );
};

const ANSWER_LEFT = WIDTH - CREASE + 34;
const drawAnswer = ({ answer, note }: ShareAnswer) => {
  const room = WIDTH - ANSWER_LEFT - EDGE;
  // A long note needs two lines, so the answer leaves room for them.
  const largest = (note?.length ?? 0) > 48 ? 96 : 124;
  return draw(
    <div
      style={{
        ...TEXT,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        width: "100%",
        height: "100%",
        paddingLeft: ANSWER_LEFT,
        color: COLOUR.surface,
      }}
    >
      <div style={{ fontSize: sizeFor(answer, room, largest, 20), lineHeight: 1.05, letterSpacing: "-0.045em", whiteSpace: "nowrap" }}>{answer}</div>
      {note ? (
        <div style={{ width: room, marginTop: 8, fontSize: 27, lineHeight: 1.2, letterSpacing: "-0.01em", color: COLOUR.light, display: "block", lineClamp: 2 }}>
          {note}
        </div>
      ) : null}
    </div>,
    BAND,
  );
};

interface Layers {
  cover: Buffer;
  words: Array<{ question: Buffer; answer: Buffer }>;
}

async function drawLayers(card: ShareCard, answers: readonly ShareAnswer[]): Promise<Layers> {
  const [cover, ...words] = await Promise.all([
    drawCover(card),
    ...answers.map(async (item) => {
      const [question, answer] = await Promise.all([drawQuestion(item.question), drawAnswer(item)]);
      return { question, answer };
    }),
  ]);
  return { cover, words };
}

const canvas = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: COLOUR.front } });

export async function drawStill(card: ShareCard): Promise<Uint8Array<ArrayBuffer>> {
  const { cover, words } = await drawLayers(card, card.answers.slice(0, 1));
  const [first] = words;
  if (!first) throw new Error("A picture needs an answer.");
  const picture = await canvas(WIDTH, HEIGHT)
    .composite([
      { input: first.question, left: 0, top: TOP },
      { input: first.answer, left: 0, top: LOW },
      { input: cover, left: 0, top: 0 },
    ])
    .png({ palette: true, colours: 128, effort: 7 })
    .toBuffer();
  return new Uint8Array(picture);
}

const MOVES = 20;
const FRAME_MS = 60;
const READ_MS = 2_400;
const MAX_ANSWERS = 3;
const part = (at: number, from: number, to: number) => {
  const share = Math.min(Math.max((at - from) / (to - from), 0), 1);
  return share * share * (3 - 2 * share);
};

/** A light patch that carries the question over the back of the ribbon. */
function patch(share: number, scale: number): Buffer {
  const from = TOP + BAND;
  const length = 110;
  const end = from + share * (LOW - from + length);
  const points = backBetween(Math.max(from, end - length), Math.min(LOW, end));
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH * scale}" height="${HEIGHT * scale}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><path fill="${COLOUR.light}" d="${path(points)}"/></svg>`,
  );
}

/** Goes through the answers three times and stops on the still picture, so a chat does not keep moving. */
export async function drawMotion(card: ShareCard): Promise<Uint8Array<ArrayBuffer>> {
  const { width, height } = MOTION_SIZE;
  const scale = width / WIDTH;
  const layers = await drawLayers(card, card.answers.slice(0, MAX_ANSWERS));
  const small = (input: Buffer) => sharp(input).resize({ width }).png({ compressionLevel: 1 }).toBuffer();
  const [cover, ...words] = await Promise.all([
    small(layers.cover),
    ...layers.words.map(async ({ question, answer }) => ({ question: await small(question), answer: await small(answer) })),
  ]);
  const way = Math.round((CREASE + LEAN) * scale);
  const [top, low] = [Math.round(TOP * scale), Math.round(LOW * scale)];

  /** The words of `now` leave along the ribbon and those of `next` follow. The old answer is gone before the new question can be read. */
  const frame = (now: number, next: number, at: number) => {
    const asked = Math.round(part(at, 0, 0.55) * way);
    const carried = part(at, 0.3, 0.72);
    const left = Math.round(part(at, 0, 0.4) * width);
    const answered = Math.round(part(at, 0.5, 1) * way);
    const row = (kind: "question" | "answer", index: number, x: number, y: number) => {
      const input = words[index]?.[kind];
      return input && Math.abs(x) < width ? [{ input, left: x, top: y }] : [];
    };
    return canvas(width, height)
      .composite([
        ...row("question", now, asked, top),
        ...row("question", next, asked - way, top),
        ...row("answer", now, left, low),
        ...row("answer", next, answered - way, low),
        { input: cover, left: 0, top: 0 },
        ...(carried > 0 && carried < 1 ? [{ input: patch(carried, scale), left: 0, top: 0 }] : []),
      ])
      .removeAlpha()
      .raw()
      .toBuffer();
  };

  const plan: Array<{ now: number; next: number; at: number; delay: number }> = [];
  for (const now of words.keys()) {
    const next = (now + 1) % words.length;
    plan.push({ now, next, at: 0, delay: READ_MS });
    for (let step = 1; step < MOVES; step += 1) plan.push({ now, next, at: step / MOVES, delay: FRAME_MS });
  }
  plan.push({ now: 0, next: 0, at: 0, delay: READ_MS });
  const frames = await Promise.all(plan.map(({ now, next, at }) => frame(now, next, at)));
  const picture = await sharp(Buffer.concat(frames), {
    raw: { width, height: height * frames.length, channels: 3, pageHeight: height },
    limitInputPixels: false,
  })
    .gif({ delay: plan.map(({ delay }) => delay), loop: 3, colours: 64, dither: 0, effort: 4 })
    .toBuffer();
  return new Uint8Array(picture);
}
