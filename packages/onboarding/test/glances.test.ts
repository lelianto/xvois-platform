import { describe, expect, it } from "vitest";
import { GLANCES } from "../src/glances.js";
import { DAY, HOUR, page, product, SHOP, world } from "./world.js";

const client = "1.1.1.1";

describe("a look at a website that has not joined", () => {
  it("gives prices with their source and time, and stores only those", async () => {
    const w = world();
    expect(await w.sites.glances.read({ url: SHOP, client })).toEqual({
      host: SHOP,
      url: "https://shop.example/",
      name: "Harbor Shop",
      readAt: "2026-12-24T08:00:00.000Z",
      offers: [{ title: "Sea lamp", price: "USD 80.00", sourceUrl: "https://shop.example/" }],
    });
    for (const kind of ["sites", "site_previews", "site_contents"]) expect(await w.store.list(kind)).toEqual([]);
    const [record] = await w.store.list(GLANCES);
    expect(JSON.stringify(record)).not.toContain(client);
    expect(JSON.stringify(record)).not.toContain("80.00 dollars");
  });

  it("starts with the prices of the page that was found, and shows three at most", async () => {
    const w = world();
    const names = ["One", "Two", "Three", "Four"];
    w.web.set("https://shop.example/", page("Shop", names.map((name, index) => product(name, `${index + 1}0.00`)).join("")));
    w.web.set("https://shop.example/special", page("Special", product("Special lamp", "5.00")));
    const { offers } = await w.sites.glances.read({ url: "https://shop.example/special?ref=private", client });
    expect(offers).toHaveLength(3);
    expect(offers[0]).toMatchObject({ title: "Special lamp", sourceUrl: "https://shop.example/special" });
    expect(w.requests.join()).not.toContain("private");
  });

  it("never says that a price is on request, because nobody checked how the page was read", async () => {
    const w = world();
    const plan = "<section><h2>Team plan</h2><p>Contact us for pricing</p><a href='/contact'>Contact sales</a></section>";
    w.web.set("https://shop.example/", page("Shop", `<h1>Pricing</h1>${plan}${product("Sea lamp", "80.00")}`));
    const all = await w.reader.read("https://shop.example/");
    expect(all.offers.some(({ price }) => price.amount === undefined)).toBe(true);
    const { offers } = await w.sites.glances.read({ url: SHOP, client });
    expect(offers.map(({ price }) => price)).toEqual(["USD 80.00"]);
  });

  it("shows the lowest price of a service, and says that it is the lowest", async () => {
    const w = world();
    const box = (name: string, price: string) => `<article><h3>${name}</h3><p>Mulai dari</p><p>${price}</p></article>`;
    w.web.set("https://shop.example/", page("Shop", `<section>${box("Kasur", "Rp 215.000")}${box("Gordyn", "Rp 35.000")}</section>`));
    const { offers } = await w.sites.glances.read({ url: SHOP, client });
    expect(offers.map(({ title, price }) => `${title}: ${price}`).sort()).toEqual(["Gordyn: from IDR 35,000", "Kasur: from IDR 215,000"]);
  });

  it("shows prices for each piece and each year with what they are for, after the others", async () => {
    const w = world();
    const box = (name: string, price: string) => `<article><h3>${name}</h3><p>Mulai dari</p><p>${price}</p></article>`;
    const boxes = `<section>${box("Sofa cleaning", "Rp 70.000/dudukan")}${box("Team plan", "Rp4jt/tahun")}</section>`;
    w.web.set("https://shop.example/", page("Shop", boxes + product("Sea lamp", "80.00")));
    const { offers } = await w.sites.glances.read({ url: SHOP, client });
    expect(offers).toEqual([
      { title: "Sea lamp", price: "USD 80.00", sourceUrl: "https://shop.example/" },
      { title: "Sofa cleaning", price: "from IDR 70,000 per dudukan", sourceUrl: "https://shop.example/" },
      { title: "Team plan", price: "from IDR 4,000,000 per year", sourceUrl: "https://shop.example/" },
    ]);
    // Owners get only what they can approve.
    expect(await w.reader.read("https://shop.example/")).not.toHaveProperty("rates");
  });

  it("says one thing about one price, and keeps the word that makes it the lowest", async () => {
    const w = world();
    const sofa = (data: string) => page("Sofa", product("Sofa cleaning", "70.00") + data);
    const inWords = { "@type": "Offer", priceSpecification: { description: "$70 per seat" } };
    const words = { "@type": "Service", name: "Sofa cleaning", offers: inWords };
    const box = (name: string) => `<article><h3>${name}</h3><p>From</p><p>$70/seat</p></article>`;
    const boxes = box("Sofa cleaning") + box("Chair cleaning");
    w.web.set("https://shop.example/", page("Shop", `<section>${boxes}</section><a href="/sofa">Sofa</a>`));
    w.web.set("https://shop.example/sofa", sofa(`<script type="application/ld+json">${JSON.stringify(words)}</script>`));
    const { offers } = await w.sites.glances.read({ url: "https://shop.example/sofa", client });
    expect(offers).toEqual([
      { title: "Sofa cleaning", price: "from USD 70.00 per seat", sourceUrl: "https://shop.example/sofa" },
      { title: "Chair cleaning", price: "from USD 70.00 per seat", sourceUrl: "https://shop.example/" },
    ]);
  });

  const homeReads = (w: ReturnType<typeof world>) => w.requests.filter((url) => url === "https://shop.example/").length;

  it("reads a website once for everybody who looks within 7 days, on every server", async () => {
    const w = world();
    const look = (who: string, sites = w.sites) => sites.glances.read({ url: SHOP, client: who });
    await Promise.all([look(client), look("2.2.2.2")]);
    w.clock.now += 7 * DAY - HOUR;
    expect((await look("3.3.3.3", w.make())).readAt).toBe("2026-12-24T08:00:00.000Z");
    expect(homeReads(w)).toBe(1);
    w.clock.now += HOUR;
    expect((await look(client)).readAt).toBe("2026-12-31T08:00:00.000Z");
    expect(homeReads(w)).toBe(2);
  });

  it("gives the parts of a kept price only to those who ask for them", async () => {
    const w = world();
    const look = async (more: object) => (await w.sites.glances.read({ url: SHOP, client, ...more })).offers[0];
    expect(await look({})).not.toHaveProperty("observed");
    expect(await look({ observed: true })).toHaveProperty("observed.price");
  });

  it("keeps more than three prices for those who ask for their parts", async () => {
    const w = world();
    w.web.set(
      "https://shop.example/",
      page("Harbor Shop", ["1.00", "2.00", "3.00", "4.00"].map((price) => product(`Lamp ${price}`, price)).join("")),
    );
    expect((await w.sites.glances.read({ url: SHOP, client })).offers).toHaveLength(3);
    expect((await w.sites.glances.read({ url: SHOP, client, observed: true })).offers).toHaveLength(4);
  });

  it("gives the text around amounts that it did not understand, only to those who ask", async () => {
    const w = world();
    w.web.set("https://shop.example/", page("Harbor Shop", "<p>Solo</p><p><b>$10</b><b>$9</b>/month for a small site</p>"));
    expect(await w.sites.glances.read({ url: SHOP, client })).not.toHaveProperty("passages");
    const { passages } = await w.sites.glances.read({ url: SHOP, client, observed: true });
    expect(passages).toEqual([{ url: "https://shop.example/", text: expect.stringContaining("$10") }]);
  });

  it("tries a website without a price again after a day", async () => {
    const w = world();
    w.web.set("https://shop.example/", page("Harbor Shop", "<p>Lamps</p>"));
    const offers = async () => (await w.sites.glances.read({ url: SHOP, client })).offers;
    expect(await offers()).toEqual([]);
    w.web.set("https://shop.example/", page("Harbor Shop", product("Sea lamp", "80.00")));
    w.clock.now += DAY - HOUR;
    expect(await offers()).toEqual([]);
    w.clock.now += HOUR;
    expect(await offers()).toHaveLength(1);
  });

  it("says why it failed, and tries again after ten minutes", async () => {
    const w = world();
    w.down.sites.add(SHOP);
    const look = () => w.sites.glances.read({ url: SHOP, client });
    await expect(look()).rejects.toMatchObject({ code: "FETCH_FAILED" });
    w.down.sites.clear();
    await expect(look()).rejects.toMatchObject({ code: "FETCH_FAILED" });
    w.clock.now += 10 * 60_000;
    expect((await look()).name).toBe("Harbor Shop");
  });

  it("does not trust a failure that an earlier version kept for a day", async () => {
    const w = world();
    w.down.sites.add(SHOP);
    const look = () => w.sites.glances.read({ url: SHOP, client });
    await expect(look()).rejects.toMatchObject({ code: "FETCH_FAILED" });
    w.down.sites.clear();
    const [kept] = await w.store.list<object>(GLANCES);
    const old = `${w.clock.now + DAY}-old`;
    await w.store.transaction(async (tx) => {
      tx.delete(GLANCES, kept!.id);
      tx.set(GLANCES, old, kept!.data);
    });
    expect((await look()).name).toBe("Harbor Shop");
  });

  it("removes what is out of date with the daily job", async () => {
    const w = world();
    await w.sites.glances.read({ url: SHOP, client });
    w.clock.now += 7 * DAY - HOUR;
    await w.sites.daily();
    expect(await w.store.list(GLANCES)).toHaveLength(1);
    w.clock.now += 2 * HOUR;
    await w.sites.daily();
    expect(await w.store.list(GLANCES)).toEqual([]);
  });

  it("follows the robots.txt of the website", async () => {
    const w = world();
    w.web.set("https://shop.example/robots.txt", { type: "text/plain", body: "User-agent: *\nDisallow: /" });
    await expect(w.sites.glances.read({ url: SHOP, client })).rejects.toMatchObject({ code: "BLOCKED_BY_ROBOTS" });
  });

  it.each(["http://127.0.0.1/", "https://localhost", "https://shop.example:8443/", "https://a:b@shop.example/", "file:///etc/passwd"])(
    "does not open %s",
    async (url) => {
      const w = world();
      await expect(w.sites.glances.read({ url, client })).rejects.toMatchObject({ code: "INVALID_URL" });
      expect(w.requests).toEqual([]);
    },
  );

  it("limits one visitor, and not the others", async () => {
    const w = world();
    const read = (index: number, who = client) =>
      w.sites.glances.read({ url: `https://s${index}.example/`, client: who }).catch((error) => error);
    for (let index = 0; index < 240; index += 1) await read(index);
    expect(await read(240)).toMatchObject({ code: "RATE_LIMITED" });
    expect(await read(61, "2.2.2.2")).toMatchObject({ code: "FETCH_FAILED" });
    w.clock.now += HOUR;
    expect(await read(62)).toMatchObject({ code: "FETCH_FAILED" });
  });

  it("never takes the place of an owner who reads a website", async () => {
    const w = world({ places: 1 });
    let free = () => {};
    const busy = new Promise<void>((done) => {
      free = done;
    });
    w.hooks.onRequest = (url) => (url.includes("slow") ? busy : undefined);
    const slow = ["slow1", "slow2"].map((name) => w.sites.glances.read({ url: `https://${name}.example/`, client }).catch(() => undefined));
    expect((await w.service.preview({ url: SHOP, client: "2.2.2.2" })).name).toBe("Harbor Shop");
    free();
    await Promise.all(slow);
  });
});

describe("a website that is left out", () => {
  it("is not read and not shown, with all its subdomains", async () => {
    const w = world();
    await w.sites.glances.hide({ domain: `www.${SHOP}`, hidden: true, reason: "The owner asked" });
    await expect(w.sites.glances.read({ url: SHOP, client })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(w.requests).toEqual([]);
    expect(await w.sites.glances.shown([SHOP, `www.${SHOP}`, `blog.${SHOP}`, "myshop.example"])).toEqual(new Set(["myshop.example"]));
    w.clock.now += DAY;
    await w.sites.glances.hide({ domain: SHOP, hidden: false, reason: "Came back" });
    expect((await w.sites.glances.read({ url: SHOP, client })).host).toBe(SHOP);
  });

  it("counts also when another address leads to it", async () => {
    const w = world();
    w.web.set("https://www.shop.example/", page("Harbor Shop", "<p>Lamps</p>"));
    w.web.set("https://shop.example/", { status: 301, location: "https://www.shop.example/" });
    await w.sites.glances.hide({ domain: "www.shop.example", hidden: true, reason: "x" });
    await expect(w.sites.glances.read({ url: SHOP, client })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("loses what was read from it before, and nothing of others is lost", async () => {
    const w = world();
    w.web.set("https://old.example/", { status: 301, location: "https://shop.example/" });
    w.web.set("https://lamps.example/", page("Lamps", product("Lamp", "9.00")));
    for (const url of [SHOP, "old.example", "lamps.example"]) await w.sites.glances.read({ url, client }).catch(() => undefined);
    await w.sites.glances.hide({ domain: SHOP, hidden: true, reason: "The owner asked" });
    const left = await w.store.list(GLANCES);
    expect(JSON.stringify(left)).not.toContain("Sea lamp");
    expect(JSON.stringify(left)).toContain("lamps.example");
  });

  it("covers a website that the operator stopped", async () => {
    const w = world();
    await w.sites.decide({ domain: SHOP, action: "stop", reason: "Pretends to be a bank" });
    expect((await w.sites.glances.shown([SHOP])).size).toBe(0);
  });
});
