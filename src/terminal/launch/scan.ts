/**
 * Read a launch's handoff in its PTY's output (PRD §4.2, C-PTY-10): the record of each of the
 * CLI's credential values, `ESC ] 7766 ; elwood-credential ; <nonce> ; <bytes> ; <digest> BEL`,
 * which the launch writes before its marker, and the marker, `ESC ] 7766 ; elwood-launch ;
 * <nonce> BEL`. Output from elsewhere can come between them, never inside one.
 */
import { sha256HexChars } from "../../pty/credential-records.ts";
import type { LaunchMarking } from "../../pty/launch-handoff.ts";

/** A credential value a launch reported: its length in UTF-8 bytes, and its salted digest. */
export type LaunchCredential = { readonly bytes: number; readonly digest: string };

/** What a scan of output up to its launch's marker found. */
export type HandoffScan = {
  /** The output before the marker, or before `held`, without the records. */
  readonly output: string;
  /** The records in that output. */
  readonly credentials: readonly LaunchCredential[];
  /** The output after the marker, when the scanned text holds it. */
  readonly afterMarker: string | undefined;
  /** The end of the scanned text that can still begin a record or the marker. */
  readonly held: string;
};

// A record after its head: a length of at most seven digits, then the digest and `BEL`.
const recordTail = new RegExp(`[1-9][0-9]{0,6};[0-9a-f]{${sha256HexChars}}\u0007`, "y");
// A record's tail that the text ends in before its `BEL`.
const recordTailStart = new RegExp(`(?:[1-9][0-9]{0,6}(?:;[0-9a-f]{0,${sha256HexChars}})?)?$`, "y");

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
  const credentials: LaunchCredential[] = [];
  let output = "";
  for (let from = 0; ; ) {
    const markerAt = text.indexOf(marker, from);
    const recordAt = text.indexOf(credentialHead, from);
    if (recordAt < 0 || (markerAt >= 0 && markerAt < recordAt)) {
      if (markerAt >= 0) {
        const afterMarker = text.slice(markerAt + marker.length);
        return { output: output + text.slice(from, markerAt), credentials, afterMarker, held: "" };
      }
      const rest = text.slice(from);
      const held = Math.max(
        headPrefixLengthAtEnd(marker, rest),
        headPrefixLengthAtEnd(credentialHead, rest),
      );
      const kept = rest.length - held;
      return {
        output: output + rest.slice(0, kept),
        credentials,
        afterMarker: undefined,
        held: rest.slice(kept),
      };
    }
    output += text.slice(from, recordAt);
    const tailAt = recordAt + credentialHead.length;
    recordTail.lastIndex = tailAt;
    const record = recordTail.exec(text);
    if (record !== null) {
      const tail = record[0];
      const lengthEnd = tail.indexOf(";");
      const digest = tail.slice(lengthEnd + 1, -1);
      credentials.push({ bytes: Number(tail.slice(0, lengthEnd)), digest });
      from = recordTail.lastIndex;
      continue;
    }
    recordTailStart.lastIndex = tailAt;
    if (recordTailStart.test(text))
      return { output, credentials, afterMarker: undefined, held: text.slice(recordAt) };
    output += text.charAt(recordAt);
    from = recordAt + 1;
  }
}
