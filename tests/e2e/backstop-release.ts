/**
 * The shared proof of C-E2E-42: with the startup gate's configured-composer evidence hidden,
 * so the real CLI looks like a release Elwood does not recognize, the session is `blocked` and
 * has written nothing of a message queued at start when the host's backstop falls; the message
 * is then submitted once, within 10 seconds of it, its turn ends, and a second message is
 * answered. Its hooks confirmed it, so no `backstop_input_unconfirmed` warning follows (PRD
 * §5.3, C-API-76, C-API-77).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both CLIs' proofs share these assertions.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { backstopInputConfirmMs } from "../../src/core/warnings/backstop-input.ts";
import type { ElwoodAgentSession, ElwoodSessionStatus } from "../../src/index.ts";
import { waitFor } from "./helpers.ts";
import type { PtyRecord } from "./pty-record.ts";
import { watchBackstop } from "./unrecognized-startup.ts";

/** The host's backstop: past the readiness deadline, well short of the 60-second default. */
export const releaseBackstopMs = 15_000;
/**
 * From the backstop to ONE's `UserPromptSubmit`. Both CLIs draw their composer, hidden from
 * Elwood here, within seconds of launch, so at the backstop no late gate holds the release:
 * it falls on that frame, and only the paste, the Enter and the hook's delivery remain.
 */
const releaseWithinMs = 10_000;
const turnMs = 90_000;
/** ONE's hook follows its Enter, so this long after the hook its confirmation bound has passed. */
const noWarningAfterHookMs = backstopInputConfirmMs + 5_000;
const ONE = "Reply exactly: ONE. Do not use tools.";
const TWO = "Reply exactly: TWO. Do not use tools.";

/** What the adapter's `UserPromptSubmit` and `Stop` hooks saw, and the hooks that see it. */
export function recordTurns() {
  const turns = { prompts: [] as { readonly prompt: string; readonly at: number }[], stops: 0 };
  const hooks = {
    UserPromptSubmit: (event: { readonly prompt: string }): undefined => {
      turns.prompts.push({ prompt: event.prompt, at: performance.now() });
    },
    Stop: (): undefined => {
      turns.stops += 1;
    },
  };
  return { turns, hooks };
}

/** Queue ONE before readiness, then prove its release at the backstop and a second turn. */
export async function proveBackstopRelease(
  session: ElwoodAgentSession,
  record: PtyRecord,
  turns: ReturnType<typeof recordTurns>["turns"],
): Promise<void> {
  const backstopOnTime = watchBackstop(session, record, releaseBackstopMs);
  let atBackstop:
    | {
        readonly status: ElwoodSessionStatus;
        readonly writes: readonly string[];
        readonly at: number;
      }
    | undefined;
  let unconfirmedWarningCount = 0;
  session.on("warning", ({ code }) => {
    if (code === "backstop_input_unconfirmed") unconfirmedWarningCount += 1;
    if (code === "initial_ready_backstop")
      atBackstop ??= {
        status: session.status,
        writes: record.writes.map(({ data }) => data),
        at: performance.now(),
      };
  });
  const queued = session.sendMessage(ONE);
  // A failed run tears the session down with this send still queued.
  queued.catch(() => {});
  await backstopOnTime();
  // The deadline blocked the unrecognized composer, and nothing of ONE reached it before.
  assert.equal(atBackstop?.status, "blocked");
  assert.ok(
    !atBackstop.writes.some((data) => data.includes(ONE) || data.includes("\u001b[200~")),
    "ONE was written before the backstop",
  );
  await queued;
  const first = await waitFor(() => turns.prompts[0], "ONE submitted", turnMs);
  const { firstOutputAt } = record;
  assert.ok(firstOutputAt !== undefined, "the recorder saw the CLI's first output");
  const submittedAfter = first.at - firstOutputAt;
  assert.ok(submittedAfter >= releaseBackstopMs, `ONE went out early, at ${submittedAfter} ms`);
  const releasedAfter = first.at - atBackstop.at;
  assert.ok(
    releasedAfter <= releaseWithinMs,
    `ONE went out ${releasedAfter} ms after the backstop`,
  );
  await waitFor(() => turns.stops >= 1 || undefined, "ONE answered", turnMs);
  await waitFor(() => session.status === "ready" || undefined, "ready after ONE", turnMs);
  await session.sendMessage(TWO);
  await waitFor(() => turns.stops >= 2 || undefined, "TWO answered", turnMs);
  await waitFor(() => session.status === "ready" || undefined, "ready after TWO", turnMs);
  // Each message was submitted once: a second release of ONE would show up by now.
  assert.deepEqual(
    turns.prompts.map(({ prompt }) => prompt),
    [ONE, TWO],
  );
  await delay(Math.max(0, first.at + noWarningAfterHookMs - performance.now()));
  assert.equal(unconfirmedWarningCount, 0, "a send the hooks confirmed was reported unconfirmed");
}
