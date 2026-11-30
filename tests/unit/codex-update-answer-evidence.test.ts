/** A newer render can retire a Codex offer while its previous writer is settling (C-ATTN-13). */
import { expect, test, vi } from "vitest";
import {
  type DrawnUpdateOffer,
  guardedHostUpdateAnswer,
} from "../../src/codex/update/answer-evidence.ts";

test("C-ATTN-13 a disappeared offer supplies no writer for the deferred same-offer retry", async () => {
  let draw: DrawnUpdateOffer | undefined;
  const physicalWrite = vi.fn();
  draw = {
    screenText: "the listed update offer",
    paint: { hostKeyClaimed: false },
    readFrame: undefined,
    async writeAutomation(digit, guard) {
      // The first barrier's observation is now stale. While its completion is delivered,
      // the queued frame removes the entire offer, so there is no new writer to try.
      const authorized = guard("the listed update offer");
      await Promise.resolve();
      draw = undefined;
      if (!authorized) return "withheld";
      physicalWrite(digit);
      return "written";
    },
  };
  const write = guardedHostUpdateAnswer(() => draw, {
    choice: { number: "2", label: "Skip" },
    matchesOffer: () => true,
    confirms: () => false,
    waitingForOutput: () => true,
  });
  await expect(write("2", () => true)).resolves.toBe("withheld");
  expect(physicalWrite).not.toHaveBeenCalled();
});

test("C-ATTN-13 a settled replacement needs its own listed choice", async () => {
  const physicalWrite = vi.fn();
  const draw: DrawnUpdateOffer = {
    screenText: "a newer native offer",
    paint: { hostKeyClaimed: false },
    readFrame: undefined,
    writeAutomation(digit, guard) {
      if (!guard(this.screenText)) return Promise.resolve("withheld" as const);
      physicalWrite(digit);
      return Promise.resolve("written" as const);
    },
  };
  const write = guardedHostUpdateAnswer(() => draw, {
    choice: { number: "2", label: "Skip" },
    matchesOffer: (frame) => frame === "the original listed offer",
    confirms: () => true,
    waitingForOutput: () => false,
  });
  // The attempt's latest-draw check can accept this frame. It still lacks the old ID's proof.
  await expect(write("2", () => true)).resolves.toBe("withheld");
  expect(physicalWrite).not.toHaveBeenCalled();
});
