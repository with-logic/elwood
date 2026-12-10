/**
 * Read a launch's handoff in its PTY's output (PRD §4.2, C-PTY-10): the record of each of the
 * CLI's credential values, `ESC ] 7766 ; elwood-credential ; <nonce> ; <bytes> ; <digest> BEL`,
 * then the count record, `ESC ] 7766 ; elwood-credential ; <nonce> ; count ; <n> BEL`, which the
 * launch writes before its marker, and the marker, `ESC ] 7766 ; elwood-launch ; <nonce> BEL`.
 * Output from elsewhere can come between them. While Elwood's reader is behind, another writer's
 * output can also land inside one: that record's head is then output, and so is the rest of it.
 */
import { sha256HexChars } from "../../pty/credential-records.ts";
import type { LaunchMarking } from "../../pty/launch-handoff.ts";

/** A credential value a launch reported: its length in UTF-8 bytes, and its salted digest. */
export type LaunchCredentialRecord = { readonly bytes: number; readonly digest: string };

/** What a scan of output up to its launch's marker found. */
export type HandoffScan = {
  /** The output before the marker, or before `held`, without the records. */
  readonly output: string;
  /** The value records in that output. */
  readonly credentialRecords: readonly LaunchCredentialRecord[];
  /** How many values the launch meant to report, from its count record, if the output has one. */
  readonly expectedCredentialCount: number | undefined;
} & (
  | {
      /** The output after the marker. */
      readonly afterMarker: string;
      readonly held: "";
    }
  | {
      readonly afterMarker: undefined;
      /** The end of the scanned text that can still begin a record or the marker. */
      readonly held: string;
    }
);

// A record after its head: a length of at most seven digits and the digest, or the count of at
// most 64 values, then `BEL`.
const recordTail = new RegExp(
  `(?:([1-9][0-9]{0,6});([0-9a-f]{${sha256HexChars}})|count;(0|[1-9][0-9]?))\u0007`,
  "y",
);
// A record's tail that the text ends in before its `BEL`, cut anywhere: a length (`4`, `41`),
// a length and part of the digest (`41;`, `41;9f3a`), or part of the count (`c`, `cou`,
// `count;`, `count;6`).
const recordTailStart = new RegExp(
  `(?:[1-9][0-9]{0,6}(?:;[0-9a-f]{0,${sha256HexChars}})?|c(?:o(?:u(?:n(?:t(?:;[0-9]{0,2})?)?)?)?)?)?$`,
  "y",
);

/** How many characters at the end of `text` could begin `head`, short of all of it. */
function headPrefixLengthAtEnd(head: string, text: string): number {
  for (let length = Math.min(head.length - 1, text.length); length > 0; length--)
    if (head.startsWith(text.slice(-length))) return length;
  return 0;
}

/**
 * Scan `text` up to `marking`'s marker, removing each record before it. An occurrence of a
 * record's head that a malformed tail follows is output, and the scan moves past it.
 */
export function scanHandoff(marking: LaunchMarking, text: string): HandoffScan {
  const { marker, credentialHead } = marking;
  const credentialRecords: LaunchCredentialRecord[] = [];
  let expectedCredentialCount: number | undefined;
  let output = "";
  for (let from = 0; ; ) {
    const markerAt = text.indexOf(marker, from);
    const recordAt = text.indexOf(credentialHead, from);
    if (recordAt < 0 || (markerAt >= 0 && markerAt < recordAt)) {
      const found = { credentialRecords, expectedCredentialCount };
      if (markerAt >= 0) {
        const afterMarker = text.slice(markerAt + marker.length);
        return { ...found, output: output + text.slice(from, markerAt), afterMarker, held: "" };
      }
      const rest = text.slice(from);
      const held = Math.max(
        headPrefixLengthAtEnd(marker, rest),
        headPrefixLengthAtEnd(credentialHead, rest),
      );
      const kept = rest.length - held;
      const unmarked = { afterMarker: undefined, held: rest.slice(kept) };
      return { ...found, output: output + rest.slice(0, kept), ...unmarked };
    }
    output += text.slice(from, recordAt);
    const tailAt = recordAt + credentialHead.length;
    recordTail.lastIndex = tailAt;
    const record = recordTail.exec(text);
    if (record !== null) {
      const [, bytes, digest, count] = record;
      if (count === undefined) credentialRecords.push({ bytes: Number(bytes), digest: digest! });
      else expectedCredentialCount = Number(count);
      from = recordTail.lastIndex;
      continue;
    }
    recordTailStart.lastIndex = tailAt;
    if (recordTailStart.test(text)) {
      const found = { credentialRecords, expectedCredentialCount, afterMarker: undefined };
      return { ...found, output, held: text.slice(recordAt) };
    }
    output += text.charAt(recordAt);
    from = recordAt + 1;
  }
}
