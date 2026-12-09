/**
 * The shared proofs of C-E2E-45 and C-E2E-46, both set up as C-E2E-42 (PRD §5.3, C-API-77).
 * C-E2E-45: a test seam drops the bytes the backstop's release sends, so the real CLI never
 * receives the message queued at start, as when a screen Elwood did not recognize swallows it.
 * No hook confirms it, and the session warns once, 30 seconds after its Enter, without it.
 * C-E2E-46: a model the CLI rejects ends the turn with no `Stop`, so only the CLI's
 * `UserPromptSubmit` can confirm a padded, CRLF message, compared as that CLI writes it.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both CLIs' proofs share these assertions.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import type { AgentDisplayName } from "../../src/core/agent-display-name.ts";
import { backstopInputConfirmMs } from "../../src/core/warnings/backstop-input.ts";
import type { ElwoodAgentSession } from "../../src/index.ts";
import { type recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { waitFor } from "./helpers.ts";
import type { PtyRecord } from "./pty-record.ts";
import { watchBackstop } from "./unrecognized-startup.ts";

type Turns = ReturnType<typeof recordTurns>["turns"];

const LOST = "Reply exactly: LOST. Do not use tools.";
/** Outer whitespace and a CRLF break, which Claude and Codex each echo their own way. */
const PADDED = "  Reply exactly: ECHO.\r\nDo not use tools.\n";
/** The release falls within 10 s of the backstop (C-E2E-42); the rest is a loaded host's slack. */
const warnedWithinMs = backstopInputConfirmMs + 20_000;
/** A hook follows its Enter, so this long after the hook the confirmation bound has passed. */
const noWarningAfterHookMs = backstopInputConfirmMs + 5_000;
const hookWithinMs = 60_000;

/** Record each `backstop_input_unconfirmed` warning as it arrives. */
function recordUnconfirmed(session: ElwoodAgentSession) {
  const unconfirmed: { readonly at: number; readonly message: string }[] = [];
  session.on("warning", ({ code, message }) => {
    if (code === "backstop_input_unconfirmed") unconfirmed.push({ at: performance.now(), message });
  });
  return unconfirmed;
}

/** Queue `text` before readiness and wait out the backstop, which releases it. */
async function releaseAtBackstop(session: ElwoodAgentSession, record: PtyRecord, text: string) {
  const backstopOnTime = watchBackstop(session, record, releaseBackstopMs);
  const queued = session.sendMessage(text);
  // A failed run tears the session down with this send still queued.
  queued.catch(() => {});
  const backstopAt = await backstopOnTime();
  await queued;
  return backstopAt;
}

/** Queue LOST before readiness; the seam drops it at the release, and the session warns once. */
export async function proveLostBackstopInput(
  session: ElwoodAgentSession,
  record: PtyRecord,
  turns: Turns,
  agentName: AgentDisplayName,
): Promise<void> {
  const unconfirmed = recordUnconfirmed(session);
  // Startup automation may send Enter before the release.
  let writesBeforeRelease = 0;
  session.on("warning", ({ code }) => {
    if (code === "initial_ready_backstop") writesBeforeRelease = record.writes.length;
  });
  // The release wrote LOST's paste and Enter, which the seam dropped before the PTY.
  const backstopAt = await releaseAtBackstop(session, record, LOST);
  const warning = await waitFor(() => unconfirmed[0], "the unconfirmed warning", warnedWithinMs);
  const after = warning.at - backstopAt;
  assert.ok(after >= backstopInputConfirmMs, `warned ${after} ms after the backstop`);
  assert.ok(after <= warnedWithinMs, `warned ${after} ms after the backstop`);
  assert.ok(warning.message.includes(`${agentName}'s UserPromptSubmit`), warning.message);
  assert.ok(warning.message.includes("30 seconds"), warning.message);
  assert.ok(!warning.message.includes("LOST"), "the warning carried the message");
  // Once: no second warning by the end of the window the criterion allows.
  await delay(Math.max(0, backstopAt + warnedWithinMs - performance.now()));
  assert.equal(unconfirmed.length, 1);
  // The CLI received neither the paste nor its separate Enter.
  assert.deepEqual(turns.prompts, []);
  assert.ok(
    !record.writes.some(({ data }) => data.includes("LOST") || data.includes("\u001b[200~")),
    "the seam let the paste through",
  );
  assert.ok(
    !record.writes.slice(writesBeforeRelease).some(({ data }) => data === "\r"),
    "the seam let Enter through",
  );
}

/** Queue PADDED before readiness; the CLI rejects its turn, and its echo alone confirms it. */
export async function proveEchoConfirms(
  session: ElwoodAgentSession,
  record: PtyRecord,
  turns: Turns,
): Promise<void> {
  const unconfirmed = recordUnconfirmed(session);
  await releaseAtBackstop(session, record, PADDED);
  const hook = await waitFor(() => turns.prompts[0], "PADDED submitted", hookWithinMs);
  // The CLI carried it as it writes it, not as Elwood pasted it.
  assert.ok(hook.prompt.includes("Reply exactly: ECHO."), "the hook carried another prompt");
  assert.notEqual(hook.prompt, PADDED);
  await delay(Math.max(0, hook.at + noWarningAfterHookMs - performance.now()));
  assert.equal(turns.stops, 0, "the rejected turn fired a Stop");
  assert.deepEqual(unconfirmed, [], "the CLI's echo did not confirm the message");
  assert.equal(turns.prompts.length, 1);
}
