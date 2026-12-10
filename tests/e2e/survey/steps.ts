/**
 * Scripted steps both CLIs' signal-survey scenarios share (C-E2E-56, PRD §12): one prompted turn,
 * an Escape followed to the turn's end, and a trust answer. Each waits with a soft bound and
 * records a `timed out` step when its signal never comes (`waits.ts`); only a start that cannot
 * be driven at all throws.
 */

import type { ElwoodDialogRequest } from "../../../src/index.ts";
import type { E2eSession } from "../session-events.ts";
import type { SignalRecording, SurveySource } from "./recorder.ts";
import { awaitSignal, listedDialogs, settle, timedOutStep, until } from "./waits.ts";

export const escapeKey = "\u001b";

/** What ends a turn on one CLI: the source and names to count, and how a timeout names it. */
export type TurnEnd = {
  readonly source: SurveySource;
  readonly name: RegExp;
  readonly label: string;
};

export type StepContext = {
  readonly session: E2eSession;
  readonly recording: SignalRecording;
};

const readyMs = 60_000;
const escapeBackMs = 30_000;
const lateEndMs = 5_000;

/** Waits for ready, sends one prompt, and waits for one more turn end than before. */
export async function turn(
  { session, recording }: StepContext,
  end: TurnEnd,
  prompt: string,
  ms = 90_000,
): Promise<void> {
  await session.waitForStatus((status) => status === "ready", readyMs);
  const ends = recording.count(end.source, end.name);
  recording.step("send prompt");
  await session.sendPrompt(prompt);
  if (!(await until(() => recording.count(end.source, end.name) > ends, ms)))
    recording.step(timedOutStep, { waitingFor: end.label, ms });
  await settle();
}

/**
 * Presses Escape and follows the turn to its end: up to 30 s for the next `ready` or turn end,
 * then up to 5 s more for a turn end that comes late or not at all (an interrupted Claude turn
 * fires no `Stop`), then 5 s for anything that follows.
 */
export async function escapeToTurnEnd({ session, recording }: StepContext, end: TurnEnd) {
  const readies = recording.count("status", "ready");
  const ends = recording.count(end.source, end.name);
  const ended = () => recording.count(end.source, end.name) > ends;
  recording.step("press Escape");
  await session.sendKeys(escapeKey);
  const back = () => ended() || recording.count("status", "ready") > readies;
  if (!(await until(back, escapeBackMs)))
    recording.step(timedOutStep, { waitingFor: `ready or ${end.label}`, ms: escapeBackMs });
  else if (!(await until(ended, lateEndMs)))
    recording.step(timedOutStep, { waitingFor: end.label, ms: lateEndMs });
  await settle(5_000);
}

/**
 * Waits for the start to settle on a status, lists the dialogs, and answers the trust dialog with
 * its trusting choice. Claude lists "No, exit" first, so the choice is found by label.
 */
export async function answerTrust({ session, recording }: StepContext): Promise<void> {
  await awaitSignal(recording, "status", /^(ready|blocked)$/, 30_000);
  const dialogs = await listedDialogs<ElwoodDialogRequest<"claude"> | ElwoodDialogRequest>(
    () => session.listDialogs(),
    5_000,
  );
  recording.step("dialogs listed", { count: dialogs.length });
  const trust = dialogs.find((dialog) => dialog.kind === "trust");
  if (trust === undefined) return;
  const yes = trust.choices.find(({ label }) => /^(yes|trust)/i.test(label));
  if (yes === undefined)
    throw new Error(`The trust dialog offers no trusting choice among ${trust.choices.length}.`);
  recording.step("answer trust");
  await session.answerDialog(trust.id, yes.id);
  await awaitSignal(recording, "status", "ready", 30_000);
}
