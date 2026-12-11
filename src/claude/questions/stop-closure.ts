/** Candidates covered by an accepted turn ending can still receive a native completion during its scan. */
import type { Candidate } from "./candidate.ts";

export const closingFromStop = new WeakMap<Candidate, number>();
