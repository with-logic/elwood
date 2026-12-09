/**
 * The shared proof of C-E2E-44. A host's `status` listener starts a real timer on the `ready`
 * that the first turn's `Stop` produces, and that timer later sends to the session. Coal
 * Harbor rechecks delivery that way. The send is not refused as late Stop input: it is
 * submitted once, answered, and its turn ends (PRD §6.3, C-HOOK-04).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both CLIs' proofs share these assertions.
import assert from "node:assert/strict";
import type { ElwoodAgentSession } from "../../src/index.ts";
import { waitFor } from "./helpers.ts";

const ONE = "Reply exactly: ONE. Do not use tools.";
const TWO = "Reply exactly: TWO. Do not use tools.";
const READY_MS = 60_000;
const TURN_MS = 90_000;
/** The host's own delay before it sends, as Coal Harbor's delivery recheck waits. */
const HOST_DELAY_MS = 1_000;

/** Prove that a send from a timer started on the Stop-made `ready` is taken. */
export async function proveStatusTimerSend(session: ElwoodAgentSession): Promise<void> {
  const prompts: string[] = [];
  let stops = 0;
  session.on("activity", (event) => {
    if (event.kind === "user_message" && event.source === "hook") prompts.push(event.text);
    if (event.kind === "hook" && event.label === "Stop") stops += 1;
  });
  await waitFor(() => (session.status === "ready" ? true : undefined), "initial ready", READY_MS);
  let hostSend: Promise<unknown> | undefined;
  let stopsAtReady: number | undefined;
  session.on("status", ({ status }) => {
    if (status !== "ready" || stops < 1 || stopsAtReady !== undefined) return;
    stopsAtReady = stops;
    setTimeout(() => {
      hostSend = session.sendMessage(TWO).then(
        () => "sent",
        (error: unknown) => error,
      );
    }, HOST_DELAY_MS);
  });
  await session.sendMessage(ONE);
  const outcome = await waitFor(() => hostSend, "the host's timer to send TWO", TURN_MS);
  assert.equal(stopsAtReady, 1, "the timer started on the ready the first Stop produced");
  assert.equal(await outcome, "sent", "the send from the host's timer was taken");
  await waitFor(
    () => (stops >= 2 && session.status === "ready" ? true : undefined),
    "TWO's turn to end",
    TURN_MS,
  );
  assert.deepEqual(
    prompts.filter((prompt) => prompt === ONE || prompt === TWO),
    [ONE, TWO],
    "each message was submitted once",
  );
}
