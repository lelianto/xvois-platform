import { currencyExponent } from "@xvois/compiler";
import { describe, expect, it } from "vitest";
import { minorUnitDigits } from "../../lib/agent/offers.js";

describe("currency digits", () => {
  it("match the compiler that writes the published amounts", () => {
    for (const currency of Intl.supportedValuesOf("currency")) {
      expect(minorUnitDigits(currency), currency).toBe(currencyExponent(currency));
    }
  });
});
