/** The real-Codex input guard admits plain Skip only on a full native offer (C-CODEX-12). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { offerSkipDigit, updateOfferVisible } from "../../e2e/codex-update-offer/screen.ts";

const offer = readFileSync(
  new URL("../../fixtures/codex-0.174.0/update/offer-100x30.txt", import.meta.url),
  "utf8",
);

test("C-CODEX-12 allows only the plain Skip digit from the full native updater", () => {
  expect(offerSkipDigit(offer)).toBe("2");
  expect(offerSkipDigit(offer.replace(/^.*enter continue.*$/m, ""))).toBeUndefined();
  expect(offerSkipDigit(offer.replace(/^.*Skip until next version.*$/m, ""))).toBeUndefined();
  expect(offerSkipDigit(offer.replace(/^.*Update available.*$/m, ""))).toBeUndefined();
  expect(offerSkipDigit(offer.replace("1. Update now", "2. Update now"))).toBeUndefined();
  expect(offerSkipDigit(offer.replace("3. Skip until", "1. Skip until"))).toBeUndefined();
  expect(updateOfferVisible(offer.replace(/^.*Update available.*$/m, ""))).toBe(true);
  expect(updateOfferVisible(offer.replace(/^.*enter continue.*$/m, ""))).toBe(true);
});
