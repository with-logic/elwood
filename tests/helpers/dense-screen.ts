/**
 * A screen too dense for the startup reports' credential masking to check (PRD §5.4,
 * C-ATTN-06): 48 rows of 189 pseudo-random ASCII punctuation characters, and a test of 64 value
 * lengths that accepts nothing, so every start and length is a string to test.
 */
import type { CredentialTest } from "../../src/core/activity/credential-mask.ts";

/** The dense screen, the same on every call. */
export function densePunctuationScreen(): string {
  let seed = 1;
  const punctuation = "!#$%&*+,-./:;=?@^_|~";
  const character = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return punctuation[seed % punctuation.length];
  };
  return Array.from({ length: 48 }, () => Array.from({ length: 189 }, character).join("")).join(
    "\n",
  );
}

/** Values of 64 lengths, none of which any string is. */
export const sixtyFourLengthsNoMatch: CredentialTest = {
  byteLengths: [20, ...Array.from({ length: 63 }, (_, index) => 21 + index)],
  matches: () => false,
};
