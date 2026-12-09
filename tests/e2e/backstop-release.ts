/**
 * The shared proof of C-E2E-42: with the startup gate's configured-composer evidence hidden,
 * so the real CLI looks like a release Elwood does not recognize, the session is `blocked` and
 * has written nothing of a message queued at start when the host's backstop falls; the message
 * is then submitted once, within 10 seconds of it, its turn ends, and a second message is
 * answered. Its hooks confirmed it, so no `backstop_input_unconfirmed` warning follows (PRD
 * §5.3, C-API-76, C-API-77). C-E2E-50 and C-E2E-52 share the same proof after a trust answer.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both CLIs' proofs share these assertions.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { bracketedPasteStart } from "../../src/core/input/constants.ts";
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
export const releaseWithinMs = 10_000;
/** A real turn, from its submit to its `Stop`. */
export const turnMs = 90_000;
/** ONE's hook follows its Enter, so this long after the hook its confirmation bound has passed. */
export const noWarningAfterHookMs = backstopInputConfirmMs + 5_000;
/** Wait past the release bound, so a late submit reports its delay rather than timing out. */
export const lateSubmitSlackMs = 20_000;
export const ONE = "Reply exactly: ONE. Do not use tools.";
export const TWO = "Reply exactly: TWO. Do not use tools.";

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
    !atBackstop.writes.some((data) => data.includes(ONE) || data.includes(bracketedPasteStart)),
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

/** Turns `recordTurns` saw. */
type Turns = ReturnType<typeof recordTurns>["turns"];

/**
 * With ONE queued at start and the CLI's trust prompt answered (`answered`), nothing of ONE is
 * written before the backstop falls within `backstopWithinMs`; ONE is then pasted and submitted
 * once within `releaseWithinMs` of it, the session reaches `ready`, TWO is submitted as usual
 * and no `backstop_input_unconfirmed` warning follows. With `answersTurns`, a model answers each
 * turn, so the session is ready again only after ONE's `Stop`. `state` describes a failed run.
 */
export async function proveAnsweredTrustRelease(proof: {
  readonly session: ElwoodAgentSession;
  readonly writes: () => readonly string[];
  readonly turns: Turns;
  readonly answered: () => Promise<unknown>;
  readonly backstopWithinMs: number;
  readonly answersTurns: boolean;
  readonly state: () => string;
}): Promise<void> {
  const { session, writes, turns } = proof;
  const statuses: ElwoodSessionStatus[] = [session.status];
  session.on("status", ({ status }) => statuses.push(status));
  const state = () => `${proof.state()}, statuses ${statuses.join(" → ")}`;
  const failed = (error: unknown) => {
    throw new Error(`${String(error)}; ${state()}`);
  };
  let atBackstop: { readonly writes: readonly string[]; readonly at: number } | undefined;
  let unconfirmed = 0;
  session.on("warning", ({ code }) => {
    if (code === "backstop_input_unconfirmed") unconfirmed += 1;
    if (code === "initial_ready_backstop")
      atBackstop ??= { writes: [...writes()], at: performance.now() };
  });
  const pastes = () => writes().filter((data) => data.includes(bracketedPasteStart)).length;
  const queued = session.sendMessage(ONE);
  // A failed run tears the session down with this send still queued.
  queued.catch(() => {});
  await proof.answered().catch(failed);
  const backstop = await waitFor(
    () => atBackstop,
    "the backstop warning",
    proof.backstopWithinMs,
  ).catch(failed);
  assert.ok(
    !backstop.writes.some((data) => data.includes(ONE) || data.includes(bracketedPasteStart)),
    `ONE was written before the backstop: ${state()}`,
  );
  const first = await waitFor(
    () => turns.prompts[0],
    "ONE submitted",
    releaseWithinMs + lateSubmitSlackMs,
  ).catch(failed);
  assert.equal(first.prompt, ONE);
  const releasedAfter = first.at - backstop.at;
  assert.ok(
    releasedAfter <= releaseWithinMs,
    `ONE went out ${releasedAfter} ms after the backstop`,
  );
  await queued;
  assert.equal(pastes(), 1, state());
  assert.ok(statuses.includes("ready"), `the session never became ready: ${state()}`);
  // The answered prompt's hold is gone for good: later input flows as usual.
  if (proof.answersTurns)
    await waitFor(() => turns.stops >= 1 || undefined, "ONE answered", turnMs);
  await waitFor(() => session.status === "ready" || undefined, "ready after ONE", turnMs);
  await session.sendMessage(TWO);
  await waitFor(() => turns.prompts[1], "TWO submitted", turnMs).catch(failed);
  assert.deepEqual(
    turns.prompts.map(({ prompt }) => prompt),
    [ONE, TWO],
    state(),
  );
  await delay(Math.max(0, first.at + noWarningAfterHookMs - performance.now()));
  assert.equal(unconfirmed, 0, `a send the hooks confirmed was reported unconfirmed: ${state()}`);
}
