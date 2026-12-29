import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { headMetaValues } from "../src/head-tags.js";
import { checkTagProof, createGuardedFetchPage } from "../src/index.js";

const NAME = "xvois-domain-verification";
const TAG = `<meta name="${NAME}" content="abc">`;
const read = (html: string) => headMetaValues(html, NAME);

it.each([
  ["a normal page", `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">${TAG}</head>`],
  ["a page without written head tags", `<!doctype html><title>Shop</title>${TAG}<p>Hello`],
  ["other quotes, order and case", `<HEAD><META content='abc' data-x=1 NAME=${NAME} /></HEAD>`],
  ["no quotes", `<head><meta name=${NAME} content=abc></head>`],
  ["scripts, styles and comments before it", `<head><!-- a > b --><style>a>b{}</style><script>if (a<b) "</p>"</script><!-->${TAG}`],
  ["a noscript part before it", `<head><noscript><link rel="stylesheet" href="/a.css"></noscript><link rel="icon" href="/i">${TAG}`],
  ["a tag with the sign > in a value", `<head><meta name="description" content="a > b">${TAG}`],
])("finds the tag in %s", (_name, html) => expect(read(html)).toEqual(["abc"]));

it.each([
  ["the body", `<html><head></head><body>${TAG}</body></html>`],
  ["after text", `<head>Hello${TAG}</head>`],
  ["after an element of the body", `<head><div></div>${TAG}</head>`],
  ["after a closed head", `<head></head>${TAG}`],
  ["a comment", `<head><!-- ${TAG} --></head>`],
  ["a comment that never ends", `<head><!-- ${TAG}</head>`],
  ["a title", `<head><title>${TAG}</title></head>`],
  ["a title after a very short comment", `<head><!--> <title> --> ${TAG}</title></head>`],
  ["a script", `<head><script>var a = '${TAG}'</script></head>`],
  ["a script that a browser ends later", `<head><script><!-- <script> </script>${TAG}</script></head>`],
  ["a style", `<head><style>${TAG}</style></head>`],
  ["a noscript part", `<head><noscript>${TAG}</noscript></head>`],
  ["a template", `<head><template>${TAG}</template></head>`],
  ["the value of another tag", `<head><meta name="description" content='${TAG}'></head>`],
  ["a value without an end", `<head><meta name="description" content="${TAG.replaceAll('"', "")}</head>`],
  ["escaped text", `<head><title>&lt;meta name="${NAME}" content="abc"&gt;</title></head>`],
  ["another name", `<head><meta name="x-${NAME}" content="abc"><meta property="${NAME}" content="abc"></head>`],
  ["a second name of the same tag", `<head><meta name="description" name="${NAME}" content="abc"></head>`],
])("does not find it in %s", (_name, html) => expect(read(html)).toEqual([]));

it("reads one tag for each account", () => {
  expect(read(`<head>${TAG}${TAG.replace("abc", "def")}</head>`)).toEqual(["abc", "def"]);
});

it("cannot be kept busy by a page", () => {
  const start = performance.now();
  for (const piece of ["<", "<!--", "<meta ", "<script>", "<title>", "<meta a=", "<meta a=' ", " ", "<!-->", "<link>", "<style></style "]) {
    read(piece.repeat(Math.floor(2_000_000 / piece.length)));
    read(`<head><meta ${piece.repeat(Math.floor(2_000_000 / piece.length))}`);
  }
  expect(performance.now() - start).toBeLessThan(5_000);
});

it("reads a real website, follows it on the same address only, and refuses a page that is too large", async () => {
  const token = "a".repeat(48);
  let large = false;
  const server = createServer((request, response) => {
    if (request.url === "/") return void response.writeHead(302, { location: "/home" }).end();
    if (large) return void response.writeHead(200).end("x".repeat(2_100_000));
    response.writeHead(200, { "content-type": "text/html" }).end(`<html><head><meta name="${NAME}" content="${token}"></head></html>`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    expect(await checkTagProof(origin, token, createGuardedFetchPage({ allowLoopback: true }))).toEqual({ state: "present" });
    // Without the permission of a test, no address inside a network is read.
    expect(await checkTagProof(origin, token, createGuardedFetchPage())).toMatchObject({ state: "unknown", problem: "SITE_UNAVAILABLE" });
    large = true;
    expect(await checkTagProof(origin, token, createGuardedFetchPage({ allowLoopback: true }))).toMatchObject({ state: "unknown" });
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
