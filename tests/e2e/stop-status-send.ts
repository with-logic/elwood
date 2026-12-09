/**
 * The shared proof of C-E2E-44. A host's `status` listener starts a real timer on the `ready`
 * that the first turn's `Stop` produces, and that timer later sends to the session. Coal
 * Harbor rechecks delivery that way. The send is not refused as late Stop input: it is
 * submitted once, answered, and its turn ends (PRD §6.3, C-HOOK-04).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: Both CLIs' proofs share these assertions.
import assert from "node:assert/strict";
import type { ElwoodAgentSession } from "../../src/index.ts";
import { sendWithin, waitForCondition } from "./bounded-steps.ts";

const ONE = "Reply exactly: ONE. Do not use tools.";
const TWO = "Reply exactly: TWO. Do not use tools.";
const READY_MS = 60_000;
const SEND_MS = 30_000;
const TURN_MS = 60_000;
/** The host's own delay before it sends, as Coal Harbor's delivery recheck waits. */
const HOST_DELAY_MS = 1_000;
/** Every step's bound together, inside the runner's timeout for either CLI's test. */
export const proofMs = READY_MS + SEND_MS + TURN_MS + SEND_MS + TURN_MS;

/** Prove that a send from a timer started on the Stop-made `ready` is taken. */
export async function proveStatusTimerSend(session: ElwoodAgentSession): Promise<void> {
  const prompts: string[] = [];
  let stops = 0;
  session.on("activity", (event) => {
    if (event.kind === "user_message" && event.source === "hook") prompts.push(event.text);
    if (event.kind === "hook" && event.label === "Stop") stops += 1;
  });
  await waitForCondition(session, () => session.status === "ready", "initial ready", READY_MS);
  let hostSend: Promise<unknown> | undefined;
  let stopsAtReady: number | undefined;
  session.on("status", ({ status }) => {
    const readyAfterStop = status === "ready" && stops >= 1;
    const alreadyArmed = stopsAtReady !== undefined;
    if (!readyAfterStop || alreadyArmed) return;
    stopsAtReady = stops;
    setTimeout(() => {
      hostSend = sendWithin(session, TWO, "TWO from the host's timer", SEND_MS).then(
        () => "sent",
        (error: unknown) => error,
      );
    }, HOST_DELAY_MS);
  });
  await sendWithin(session, ONE, "ONE", SEND_MS);
  await waitForCondition(
    session,
    () => hostSend !== undefined,
    "the host's timer to send TWO",
    TURN_MS,
  );
  assert.equal(stopsAtReady, 1, "the timer started on the ready the first Stop produced");
  assert.equal(await hostSend, "sent", "the send from the host's timer was taken");
  await waitForCondition(
    session,
    () => stops >= 2 && session.status === "ready",
    "TWO's turn to end",
    TURN_MS,
  );
  assert.deepEqual(
    prompts.filter((prompt) => prompt === ONE || prompt === TWO),
    [ONE, TWO],
    "each message was submitted once",
  );
}
