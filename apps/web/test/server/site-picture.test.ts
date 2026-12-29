import type { FetchLike } from "@xvois/shared";
import { describe, expect, it } from "vitest";
import { createSitePictures, pictureAddress, pictureResponse, pictureType } from "../../lib/server/site-picture.js";

const PAGE = "https://shop.example/";
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
const meta = (name: string, content: string, key = "property") => `<meta ${key}="${name}" content="${content}">`;

describe("the address of the picture", () => {
  it.each([
    ["the picture for links", meta("og:image", "/a.png?x=1&amp;y=2"), "https://shop.example/a.png?x=1&y=2"],
    [
      "the secure one first",
      meta("og:image", "http://a.example/a.png") + meta("og:image:secure_url", "https://a.example/b.png"),
      "https://a.example/b.png",
    ],
    ["the first of several", meta("og:image", "/1.png") + meta("og:image", "/2.png"), "https://shop.example/1.png"],
    ["the one of X when there is no other", meta("twitter:image", "https://cdn.example/x.jpg", "name"), "https://cdn.example/x.jpg"],
    ["other quotes and another order", `<META content='/a.png' data-x="a>b" property=og:image />`, "https://shop.example/a.png"],
  ])("is %s", (_name, html, address) => {
    expect(pictureAddress(`<html><head>${html}</head>`, PAGE)).toBe(address);
  });

  it.each([
    ["no picture", "<title>Shop</title>"],
    ["an empty one", meta("og:image", "")],
    ["a script", meta("og:image", "javascript:alert(1)")],
    ["a picture inside the page", meta("og:image", "data:image/png;base64,AAAA")],
    ["a tag without an end", '<meta property="og:image" content="/a.png'],
  ])("is missing for %s", (_name, html) => {
    expect(pictureAddress(html, PAGE)).toBeUndefined();
  });

  it("is found or given up quickly in a page that is made to be slow", () => {
    const start = performance.now();
    for (const part of ["<meta ", '<meta "', "<meta a=", "<meta aaaaaaaa", "<meta ="]) pictureAddress(part.repeat(400_000), PAGE);
    pictureAddress(`<meta ${"a".repeat(2_000_000)}`, PAGE);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

it("knows a picture by its bytes, and takes no SVG", () => {
  const bytes = (text: string) => Uint8Array.from(text, (character) => character.charCodeAt(0));
  expect(pictureType(new Uint8Array(PNG))).toBe("image/png");
  expect(pictureType(bytes("\xff\xd8\xff\xe0aaaaaaaa"))).toBe("image/jpeg");
  expect(pictureType(bytes("GIF89aaaaaaa"))).toBe("image/gif");
  expect(pictureType(bytes("RIFFaaaaWEBPVP8 "))).toBe("image/webp");
  expect(pictureType(bytes("\0\0\0\x20ftypavif"))).toBe("image/avif");
  expect(pictureType(bytes('<svg xmlns="http://www.w3.org/2000/svg">'))).toBeUndefined();
  expect(pictureType(new Uint8Array())).toBeUndefined();
});

function website(files: Record<string, { type?: string; body: string | number[]; status?: number }>) {
  const asked: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    asked.push(url);
    const file = files[url];
    const body = Buffer.from((file?.body ?? "") as string);
    return {
      url,
      status: file ? (file.status ?? 200) : 404,
      headers: new Headers({ "content-type": file?.type ?? "text/html" }),
      body: (async function* () {
        yield body;
      })(),
      text: async () => body.toString(),
    };
  };
  const resolver = async (host: string) => [host === "inside.example" ? "10.0.0.1" : "93.184.216.34"];
  return { asked, pictures: createSitePictures({ fetchImpl, resolver }) };
}

describe("reading the picture of a website", () => {
  it("gives the bytes with the type that they really have", async () => {
    const { pictures } = website({
      [PAGE]: { body: meta("og:image", "https://cdn.example/a") },
      "https://cdn.example/a": { type: "text/html", body: PNG },
    });
    const picture = await pictures.read("https://shop.example");
    expect(picture?.type).toBe("image/png");
    expect([...(picture?.body ?? [])]).toEqual(PNG);
  });

  it("asks nothing more when robots.txt says no", async () => {
    const { pictures, asked } = website({
      "https://shop.example/robots.txt": { type: "text/plain", body: "User-agent: *\nDisallow: /" },
      [PAGE]: { body: meta("og:image", "/a.png") },
    });
    expect(await pictures.read("https://shop.example")).toBeUndefined();
    expect(asked).toEqual(["https://shop.example/robots.txt"]);
  });

  it("never opens an address inside a private network", async () => {
    const { pictures, asked } = website({
      [PAGE]: { body: meta("og:image", "https://inside.example/a.png") },
      "https://inside.example/a.png": { body: PNG },
    });
    await expect(pictures.read("https://shop.example")).rejects.toMatchObject({ code: "BLOCKED_URL" });
    expect(asked).not.toContain("https://inside.example/a.png");
  });

  it("answers without a picture when there is none or the website is away", async () => {
    const none = await pictureResponse(async () => undefined);
    expect([none.status, none.headers.get("cache-control")]).toEqual([204, "private, max-age=3600"]);
    const away = await pictureResponse(async () => Promise.reject(new Error("away")));
    expect([away.status, away.headers.get("cache-control")]).toEqual([204, "private, max-age=300"]);
  });
});
