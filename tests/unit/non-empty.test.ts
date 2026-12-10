/** The non-empty list guard the credential test's lengths rely on (PRD §5.4). */
import { expect, test } from "vitest";
import { isNonEmpty } from "../../src/core/non-empty.ts";

test.each([
  ["a list with an item", [8], true],
  ["an empty list", [], false],
  ["a sparse list with no first item", new Array<number>(1), false],
] as const)("C-ATTN-06 treats %s as non-empty: %s", (_name, items, expected) => {
  expect(isNonEmpty(items)).toBe(expected);
});
