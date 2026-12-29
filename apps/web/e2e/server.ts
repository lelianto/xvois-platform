import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { createTestKey, SELLER, TEST_KEY_ID, writeOtherSeller, writeSellerFixture } from "../test/seller-fixture.js";
import { startSite } from "./site-server.js";

declare module "vitest" {
  export interface ProvidedContext {
    baseUrl: string;
    /** Public key of the seller that the test site signs quotes for. */
    sellerKey: string;
    voisMailDir: string;
  }
}

/** Starts the production build on a free port and stops it after the tests. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const key = createTestKey();
  const sellersDir = await mkdtemp(join(tmpdir(), "xvois-sellers-"));
  const sellerDir = join(sellersDir, SELLER);
  const clean = async () => {
    await rm(sellersDir, { recursive: true, force: true });
  };
  await writeSellerFixture(sellerDir, Date.now());
  await writeOtherSeller(sellersDir, Date.now());
  const voisMailDir = join(sellerDir, "test-mail");
  const site = await startSite({
    root: project.config.root,
    host: "127.0.0.1",
    env: () => ({
      XVOIS_QUOTE_KEY_DOMAIN: SELLER,
      XVOIS_QUOTE_SIGNING_KEY: key.privateKey,
      XVOIS_QUOTE_KEY_ID: TEST_KEY_ID,
      XVOIS_SELLERS_DIR: sellersDir,
      XVOIS_SELLER_MASTER_KEY: randomBytes(32).toString("base64"),
      XVOIS_VOICE_ENABLED: "true",
      XVOIS_VOICE_PROJECT: "local-test-fixture",
      XVOIS_AUTH_SECRET: randomBytes(32).toString("hex"),
      XVOIS_MAIL_DIR: voisMailDir,
    }),
  }).catch(async (error: unknown) => {
    await clean();
    throw error;
  });
  project.provide("baseUrl", site.url);
  project.provide("sellerKey", key.publicKey);
  project.provide("voisMailDir", voisMailDir);
  return async () => {
    await site.stop();
    await clean();
  };
}
