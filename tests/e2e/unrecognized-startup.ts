/** Time the backstop warning from the native PTY's first output (PRD §5.4, C-API-75). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both proofs share these assertions.
import assert from "node:assert/strict";
import type { ElwoodAgentSession } from "../../src/index.ts";
import { waitFor } from "./helpers.ts";
import type { PtyRecord } from "./pty-record.ts";

/** How much later than the host's backstop a loaded host may see it fall. */
const backstopSlackMs = 10_000;

/**
 * Time the backstop warning as it is emitted, watching from before it can fall. It falls
 * `backstopMs` after the first frame, which follows the CLI's first output, so a warning
 * sooner than that after the output fell early. The returned check awaits and judges it, and
 * returns when it arrived.
 */
export function watchBackstop(session: ElwoodAgentSession, record: PtyRecord, backstopMs: number) {
  let warning: { readonly at: number; readonly message: string } | undefined;
  session.on("warning", ({ code, message }) => {
    if (code === "initial_ready_backstop") warning ??= { at: performance.now(), message };
  });
  return async () => {
    const { at, message } = await waitFor(
      () => warning,
      "the backstop warning",
      backstopMs + backstopSlackMs,
    );
    const { firstOutputAt } = record;
    assert.ok(firstOutputAt !== undefined, "the recorder saw the CLI's first output");
    assert.ok(at - firstOutputAt >= backstopMs, "the backstop fell early");
    assert.ok(at - firstOutputAt <= backstopMs + backstopSlackMs, "the backstop was late");
    assert.ok(message.includes(`within ${backstopMs / 1_000} seconds of the first frame`));
    return at;
  };
}
