/**
 * The work one startup screen's credential masking may do (PRD §5.4, C-ATTN-06), and each
 * string's verdict, which a screen often repeats, so a string is tested once.
 */
import type { CredentialTest } from "./credential-mask.ts";

/**
 * The most strings one screen's masking tests, about 0.2 s of hashing; the most UTF-16 code units
 * they hold together, which bounds the hashing when the values are long; and the most candidates
 * it takes, tested before or not, which bounds the work on a large screen that repeats itself. A
 * screen that needs more, such as one full of random punctuation, is not checked.
 */
const maxTestedStrings = 200_000;
const maxTestedCodeUnits = 16_000_000;
const maxCandidates = 1_000_000;

/**
 * What one screen's masking has tested: each string's verdict, their UTF-16 code units, and how
 * many candidates it has taken.
 */
export type Tested = {
  readonly verdicts: Map<string, boolean>;
  codeUnits: number;
  candidates: number;
};

/**
 * Whether `candidate` is a value `credentials` accepts, from `tested`'s verdict when it was
 * tested before; `undefined` once the screen's masking has taken as many candidates, or tested
 * as many strings or code units, as it may.
 */
export function verdictOn(candidate: string, credentials: CredentialTest, tested: Tested) {
  tested.candidates += 1;
  if (tested.candidates > maxCandidates) return undefined;
  const known = tested.verdicts.get(candidate);
  if (known !== undefined) return known;
  tested.codeUnits += candidate.length;
  if (tested.verdicts.size === maxTestedStrings || tested.codeUnits > maxTestedCodeUnits)
    return undefined;
  const verdict = credentials.matches(candidate);
  tested.verdicts.set(candidate, verdict);
  return verdict;
}

/** A screen's masking before it has tested anything. */
export const newTested = (): Tested => ({ verdicts: new Map(), codeUnits: 0, candidates: 0 });
