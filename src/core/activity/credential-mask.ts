/**
 * Mask whole credential values in a startup screen Elwood reports (PRD §5.4, C-ATTN-06). Elwood
 * holds no value, only each value's length and a test of whether a string is one. So it tests
 * each string of a value's length that could be a whole value on the screen: one that starts at
 * the start of a run, characters other than whitespace, box drawing and block elements, or after
 * ASCII punctuation in it, and ends at a run's end or before ASCII punctuation, where a value
 * wrapped across rows goes on in the next row's first run.
 */

/** A test of whether a string is one of a launch's credential values. */
export type CredentialTest = {
  /** The values' lengths, in UTF-8 bytes. */
  readonly byteLengths: readonly number[];
  /** Whether `candidate` is one of the values. */
  readonly matches: (candidate: string) => boolean;
};

/** What replaces each row's part of a masked value. */
const maskText = "[REDACTED]";
/** A run: characters other than whitespace, box drawing and block elements (U+2500 to U+259F). */
const runPattern = /[^\s─-▟]+/gu;
const asciiPunctuation = /[!-/:-@[-`{-~]/;
/** The rows one value spans, at most. */
const maxWrapRows = 16;
/**
 * The most strings one screen's masking tests, about 0.2 s of hashing, and the most UTF-16 units
 * they hold together, which bounds the hashing when the values are long: a screen that needs
 * more, such as one full of random punctuation, is not checked.
 */
const maxTestedStrings = 200_000;
const maxTestedUnits = 16_000_000;

type Run = { readonly row: number; readonly start: number; readonly text: string };
type Range = { readonly start: number; readonly end: number };
/** A run a value can start in, then each run it can wrap onto. */
type Chain = readonly [Run, ...Run[]];

/** `row` with each of `ranges`, merged where they overlap or touch, replaced by the mask. */
function applyMasks(row: string, ranges: readonly Range[]): string {
  const merged: { start: number; end: number }[] = [];
  for (const { start, end } of [...ranges].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous !== undefined && start <= previous.end) previous.end = Math.max(previous.end, end);
    else merged.push({ start, end });
  }
  let masked = "";
  let at = 0;
  for (const { start, end } of merged) {
    masked += `${row.slice(at, start)}${maskText}`;
    at = end;
  }
  return masked + row.slice(at);
}

/**
 * Each run a value can start in, with the runs it can wrap onto: a run before its row's last
 * alone; a row's last run, then the next row's first run, and on while a row holds only that
 * run, across at most 16 rows, and no further once the runs it wrapped onto hold
 * `longestValueBytes` UTF-16 units. A value has no more UTF-16 units than UTF-8 bytes, so no
 * value can reach past that.
 */
function chainsOf(runs: readonly (readonly Run[])[], longestValueBytes: number): Chain[] {
  const chains: Chain[] = [];
  for (const [row, rowRuns] of runs.entries()) {
    const last = rowRuns.at(-1);
    if (last === undefined) continue;
    for (const run of rowRuns.slice(0, -1)) chains.push([run]);
    const chain: [Run, ...Run[]] = [last];
    let wrapped = 0;
    for (const following of runs.slice(row + 1, row + maxWrapRows)) {
      const [first] = following;
      if (first === undefined || wrapped >= longestValueBytes) break;
      chain.push(first);
      wrapped += first.text.length;
      if (following.length > 1) break;
    }
    chains.push(chain);
  }
  return chains;
}

/** A chain's text, and the offsets in it a value can start and end at. */
type ChainText = {
  readonly text: string;
  /** Where a value can start: its UTF-16 offset, and its UTF-8 byte offset. */
  readonly starts: readonly { readonly at: number; readonly byte: number }[];
  /** The UTF-16 offset `bytes` UTF-8 bytes after a start, where a character begins there. */
  readonly endAfter: (
    start: { readonly at: number; readonly byte: number },
    bytes: number,
  ) => number | undefined;
  /** Whether a value can end at each offset. */
  readonly ends: Uint8Array;
};

/** `chain`'s text: a value starts in its first run, and ends at a run's end or before punctuation. */
function chainText(chain: Chain): ChainText {
  const text = chain.map((run) => run.text).join("");
  const ends = new Uint8Array(text.length + 1);
  const starts = [{ at: 0, byte: 0 }];
  const ascii = !/[^\0-\x7f]/.test(text);
  const atByte = new Map<number, number>([[0, 0]]);
  let at = 0;
  let bytes = 0;
  for (const [index, run] of chain.entries()) {
    for (const char of run.text) {
      if (asciiPunctuation.test(char)) {
        ends[at] = 1;
        if (index === 0) starts.push({ at: at + 1, byte: bytes + 1 });
      }
      at += char.length;
      bytes += ascii ? 1 : Buffer.byteLength(char);
      if (!ascii) atByte.set(bytes, at);
    }
    ends[at] = 1;
  }
  const endAfter = ascii
    ? (start: { readonly at: number }, length: number) => start.at + length
    : (start: { readonly byte: number }, length: number) => atByte.get(start.byte + length);
  return { text, starts, endAfter, ends };
}

/** What one screen's masking has tested: each string's verdict, and their UTF-16 units. */
type Tested = { readonly verdicts: Map<string, boolean>; units: number };

/**
 * Where in `chain`'s text each value `credentials` accepts is; `undefined` once the screen's
 * masking has tested as many strings, or as many units, as it may. `tested` keeps the test's
 * verdict on each string, which a screen often repeats.
 */
function valuesIn(chain: Chain, credentials: CredentialTest, tested: Tested): Range[] | undefined {
  const { verdicts } = tested;
  const { text, starts, endAfter, ends } = chainText(chain);
  const values: Range[] = [];
  for (const start of starts)
    for (const length of credentials.byteLengths) {
      const end = endAfter(start, length);
      if (end === undefined || ends[end] !== 1) continue;
      const candidate = text.slice(start.at, end);
      let isValue = verdicts.get(candidate);
      if (isValue === undefined) {
        tested.units += candidate.length;
        if (verdicts.size === maxTestedStrings || tested.units > maxTestedUnits) return undefined;
        isValue = credentials.matches(candidate);
        verdicts.set(candidate, isValue);
      }
      if (isValue) values.push({ start: start.at, end });
    }
  return values;
}

/**
 * `screen` with each whole value that `credentials` accepts replaced by `[REDACTED]`, in each
 * row it spans (`chainsOf`). A part or elision of a value stays. `undefined` when the screen
 * holds more strings that could be a value than its masking may test.
 */
export function maskCredentialValues(
  screen: string,
  credentials: CredentialTest,
): string | undefined {
  const rows = screen.split("\n");
  const runs = rows.map((row, index): Run[] =>
    [...row.matchAll(runPattern)].map((match) => ({
      row: index,
      start: match.index,
      text: match[0],
    })),
  );
  const masks = rows.map((): Range[] => []);
  const tested: Tested = { verdicts: new Map(), units: 0 };
  for (const chain of chainsOf(runs, Math.max(...credentials.byteLengths))) {
    const values = valuesIn(chain, credentials, tested);
    if (values === undefined) return undefined;
    for (const value of values) {
      let offset = 0;
      for (const run of chain) {
        const from = Math.max(value.start - offset, 0);
        const to = Math.min(value.end - offset, run.text.length);
        if (from < to) masks[run.row]!.push({ start: run.start + from, end: run.start + to });
        offset += run.text.length;
      }
    }
  }
  return rows.map((row, index) => applyMasks(row, masks[index]!)).join("\n");
}
