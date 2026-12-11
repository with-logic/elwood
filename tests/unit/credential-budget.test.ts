/**
 * The startup-screen masking's budgets at their exact limits (PRD §5.4, C-ATTN-06): a screen
 * gives up only once it needs more than 1,000,000 candidates, 200,000 strings or 16,000,000
 * UTF-16 code units, never at the limit itself.
 */
import { strictEqual } from "node:assert";
import { expect, test } from "vitest";
import { newTested, verdictOn } from "../../src/core/activity/credential-budget.ts";
import type { CredentialTest } from "../../src/core/activity/credential-mask.ts";

const noMatch: CredentialTest = { byteLengths: [8], matches: () => false };

test("C-ATTN-06 takes 1,000,000 candidates, and gives up on the next", () => {
  const tested = newTested();
  for (let candidate = 0; candidate < 1_000_000; candidate++)
    strictEqual(verdictOn("repeated", noMatch, tested), false);
  expect(verdictOn("repeated", noMatch, tested)).toBeUndefined();
});

test("C-ATTN-06 tests 200,000 strings, and gives up on the next new one", () => {
  const tested = newTested();
  for (let string = 0; string < 200_000; string++)
    strictEqual(verdictOn(`s${string}`, noMatch, tested), false);
  expect(verdictOn("s0", noMatch, tested)).toBe(false);
  expect(verdictOn("one more", noMatch, tested)).toBeUndefined();
});

test("C-ATTN-06 tests strings of 16,000,000 code units, and gives up past them", () => {
  const tested = newTested();
  // 16 different strings of 1,000,000 code units each: `a…`, `b…`, … `p…`.
  for (let string = 0; string < 16; string++)
    expect(verdictOn(String.fromCharCode(97 + string).repeat(1_000_000), noMatch, tested)).toBe(
      false,
    );
  expect(tested.codeUnits).toBe(16_000_000);
  expect(verdictOn("y", noMatch, tested)).toBeUndefined();
});
