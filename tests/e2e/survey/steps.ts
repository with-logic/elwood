/**
 * Scripted steps both CLIs' signal-survey scenarios share (C-E2E-56, PRD §12): one prompted turn,
 * an Escape followed to the turn's end, a trust answer, and a count of the models a session's log
 * names. Each wait has a soft bound and records a `timed out` step when its signal never comes
 * (`waits.ts`); only a start that cannot be driven at all throws. A prompt is marked twice:
 * `send prompt` when `sendPrompt` is called and `prompt sent` when it resolves, once Elwood has
 * written Enter (`pasteSettleDelayMs` after the paste), so a signal can be timed from either.
 */

import type { ElwoodDialogRequest } from "../../../src/index.ts";
import type { E2eSession } from "../session-events.ts";
import type { SignalRecording } from "./recorder.ts";
import {
  awaitSignal,
  listedDialogs,
  named,
  type Signal,
  settle,
  timedOutStep,
  until,
} from "./waits.ts";

export const escapeKey = "\u001b";

/** What ends a turn on one CLI: the source and names to count, and the label a timeout uses. */
export type TurnEnd = Signal & { readonly name: RegExp };

export type StepContext = {
  readonly session: E2eSession;
  readonly recording: SignalRecording;
};

const readyMs = 60_000;
const escapeBackMs = 30_000;
const lateEndMs = 5_000;
const settledStatus: Signal = {
  source: "status",
  name: /^(ready|blocked)$/,
  label: "status:ready-or-blocked",
};

/** Sends a prompt, marking when it was called and when Elwood had written its Enter. */
export async function sendPrompt({ session, recording }: StepContext, prompt: string) {
  recording.step("send prompt");
  await session.sendPrompt(prompt);
  recording.step("prompt sent");
}

/** Waits for ready, sends one prompt, and waits for one more turn end than before. */
export async function turn(context: StepContext, end: TurnEnd, prompt: string, ms = 90_000) {
  const { session, recording } = context;
  await session.waitForStatus((status) => status === "ready", readyMs);
  const ends = recording.count(end.source, end.name);
  await sendPrompt(context, prompt);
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
    recording.step(timedOutStep, { waitingFor: `ready-or-${end.label}`, ms: escapeBackMs });
  else if (!(await until(ended, lateEndMs)))
    recording.step(timedOutStep, { waitingFor: end.label, ms: lateEndMs });
  await settle(5_000);
}

/**
 * Waits for the start to settle on a status, lists the dialogs, and answers the trust dialog with
 * its trusting choice. Claude lists "No, exit" first, so the choice is found by label.
 */
export async function answerTrust({ session, recording }: StepContext): Promise<void> {
  await awaitSignal(recording, settledStatus, 30_000);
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
  await awaitSignal(recording, named("status", "ready"), 30_000);
}

/**
 * Records how many distinct models the session's log records name so far, read from the raw
 * records with `model`, so a fixture shows plainly whether a model switch took.
 */
export function recordModelsUsed(recording: SignalRecording, model: (record: unknown) => unknown) {
  const models = recording
    .raw()
    .filter((entry) => entry.source === "log")
    .map((entry) => model(entry.detail))
    .filter((name) => typeof name === "string");
  recording.step("models used", { count: new Set(models).size });
}
