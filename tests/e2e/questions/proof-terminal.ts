/** The recorded native terminal of a real-CLI question proof sandbox (PRD §12, C-E2E-18, C-E2E-19). */
import { Buffer } from "node:buffer";
import type { nodePtyFactory } from "../../../src/pty/node.ts";

type NativePty = ReturnType<typeof nodePtyFactory>;

/** Records what reaches `cli`'s terminal and lets a proof act on Elwood's writes or press keys. */
export function proofTerminal(cli: string) {
  const writes: string[] = [];
  let native: NativePty | undefined;
  let listener: ((data: string) => void) | undefined;
  return {
    writes,
    /** `pty`, recording each write and showing it to the `beforeWrite` listener before it is sent. */
    wrap(pty: NativePty): NativePty {
      native = pty;
      return {
        ...pty,
        write(data) {
          const text = typeof data === "string" ? data : Buffer.from(data).toString();
          writes.push(text);
          listener?.(text);
          pty.write(data);
        },
      };
    },
    /** Runs `next` with each write just before it reaches the native terminal. The terminal's own
     * replies to the CLI's queries pass through too, so a listener matches the key it expects. */
    beforeWrite(next: ((data: string) => void) | undefined) {
      listener = next;
    },
    /** A key pressed at the native terminal: it bypasses Elwood, and `writes` records it as `press:`. */
    press(input: string) {
      if (!native) throw new Error(`The native ${cli} terminal has not started`);
      writes.push(`press:${input}`);
      native.write(input);
    },
  };
}
