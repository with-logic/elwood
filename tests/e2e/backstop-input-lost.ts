/**
 * The shared proof of C-E2E-45: set up as C-E2E-42, with a test seam that drops the bytes the
 * backstop's release sends, so the real CLI never receives the message queued at start, as when
 * a screen Elwood did not recognize swallows it. No hook confirms it, and the session warns
 * once, 30 seconds after its Enter, without the message (PRD §5.3, C-API-77).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both CLIs' proofs share these assertions.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import type { AgentDisplayName } from "../../src/core/agent-display-name.ts";
import { backstopInputConfirmMs } from "../../src/core/warnings/backstop-input.ts";
import type { ElwoodAgentSession } from "../../src/index.ts";
import { type recordTurns, releaseBackstopMs } from "./backstop-release.ts";
import { waitFor } from "./helpers.ts";
import type { PtyRecord } from "./pty-record.ts";
import { watchBackstop } from "./unrecognized-startup.ts";

const LOST = "Reply exactly: LOST. Do not use tools.";
/** The release falls within 10 s of the backstop (C-E2E-42); the rest is a loaded host's slack. */
const warnedWithinMs = backstopInputConfirmMs + 20_000;

/** Queue LOST before readiness; the seam drops it at the release, and the session warns. */
export async function proveLostBackstopInput(
  session: ElwoodAgentSession,
  record: PtyRecord,
  turns: ReturnType<typeof recordTurns>["turns"],
  agent: AgentDisplayName,
): Promise<void> {
  const backstopOnTime = watchBackstop(session, record, releaseBackstopMs);
  let backstopAt: number | undefined;
  const unconfirmed: { readonly at: number; readonly message: string }[] = [];
  session.on("warning", ({ code, message }) => {
    if (code === "initial_ready_backstop") backstopAt ??= performance.now();
    if (code === "backstop_input_unconfirmed") unconfirmed.push({ at: performance.now(), message });
  });
  const queued = session.sendMessage(LOST);
  // A failed run tears the session down with this send still queued.
  queued.catch(() => {});
  await backstopOnTime();
  assert.ok(backstopAt !== undefined, "the backstop warned");
  // The release wrote LOST's paste and Enter, which the seam dropped before the PTY.
  await queued;
  const warning = await waitFor(() => unconfirmed[0], "the unconfirmed warning", warnedWithinMs);
  const after = warning.at - backstopAt;
  assert.ok(after >= backstopInputConfirmMs, `warned ${after} ms after the backstop`);
  assert.ok(after <= warnedWithinMs, `warned ${after} ms after the backstop`);
  assert.ok(warning.message.includes(`${agent}'s UserPromptSubmit`), warning.message);
  assert.ok(warning.message.includes("30 seconds"), warning.message);
  assert.ok(!warning.message.includes("LOST"), "the warning carried the message");
  assert.equal(unconfirmed.length, 1);
  // The CLI never received LOST: no hook took it, and no paste reached the PTY.
  assert.deepEqual(turns.prompts, []);
  assert.ok(
    !record.writes.some(({ data }) => data.includes("LOST") || data.includes("\u001b[200~")),
    "the seam let the paste through",
  );
}
