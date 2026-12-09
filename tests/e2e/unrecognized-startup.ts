/**
 * The checks the real-CLI unrecognized startup proofs share. Within 20 s of the CLI's first
 * output the session is `blocked` with the screen's attention and has reported the screen
 * once with the deadline label. It holds the message queued at start and has written
 * nothing to the screen. A host's `readinessBackstopMs` warns on time (C-E2E-30, C-E2E-31,
 * PRD §5.4, C-ATTN-11, C-API-75).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both proofs share these assertions.
import assert from "node:assert/strict";
import type { ElwoodAgentKind, ElwoodAgentSession } from "../../src/index.ts";
import { type E2eSession, observeSession, waitFor } from "./helpers.ts";
import type { PtyRecord } from "./pty-record.ts";
import { isTerminalProtocolReply } from "./terminal-protocol-reply.ts";

/** The deadline is 10 s after the first frame; the rest is slack for a loaded host. */
const reportWithinMs = 20_000;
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

/** Assertion messages never print the screen, which can show account details or a key. */
export async function awaitStartupBlock(
  session: E2eSession,
  record: PtyRecord,
  sent: Promise<unknown>,
  expected: {
    readonly label: `${ElwoodAgentKind}-unrecognized-startup`;
    readonly screen: string;
    /** The report's exact text when it may not carry the screen; otherwise it holds `screen`. */
    readonly reported?: string;
  },
) {
  const observed = observeSession(session);
  // A held send stays pending: neither submitted nor refused.
  const outcome: { current: "pending" | "fulfilled" | "rejected" } = { current: "pending" };
  void sent.then(
    () => {
      outcome.current = "fulfilled";
    },
    () => {
      outcome.current = "rejected";
    },
  );
  const report = await waitFor(
    () => observed.activities.find((event) => event.kind === "unrecognized_startup"),
    "the unrecognized startup report",
    60_000,
  );
  // Polling finds the report after it was emitted, so this bounds it from above. Both times
  // are monotonic, so a wall-clock change cannot shorten the interval.
  const reportedAt = performance.now();
  assert.equal(session.status, "blocked");
  const attention = observed.activities.filter((event) => event.kind === "attention");
  assert.deepEqual(
    attention.map((event) => event.label),
    [expected.label],
  );
  assert.equal(report.label, "initial_ready_deadline");
  if (expected.reported === undefined) {
    assert.ok(report.text.includes(expected.screen), "the report holds the screen");
  } else {
    assert.ok(
      report.text === expected.reported,
      "the report carries its fixed text, not the screen",
    );
  }
  const { firstOutputAt } = record;
  assert.ok(firstOutputAt !== undefined, "the recorder saw the CLI's first output");
  assert.ok(reportedAt - firstOutputAt <= reportWithinMs, "the screen was reported late");
  assert.ok(session.terminal.snapshot().text.includes(expected.screen), "the screen is still up");
  assert.equal(outcome.current, "pending", "the queued message is held");
  const input = () => record.writes.filter(({ data }) => !isTerminalProtocolReply(data));
  assert.deepEqual(input(), [], "nothing was written to the screen");
  return { observed, outcome, input };
}
