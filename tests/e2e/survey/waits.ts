/**
 * Soft waits for the signal survey (C-E2E-56, PRD §12): a signal that never comes is a finding,
 * recorded as a `timed out` step with what was awaited, not a test failure.
 */

import type { SignalRecording, SurveySource } from "./recorder.ts";

/** The step a soft wait records when its signal never came. */
export const timedOutStep = "timed out";

/** Polls until `check` holds or `ms` passes; true when it held. */
export async function until(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

/**
 * Lists dialogs until one is listed or `ms` passes. A dialog is listed from a settled screen, so a
 * list taken while the CLI is still drawing, just after the `dialog` event, can be empty.
 */
export async function listedDialogs<T>(list: () => Promise<readonly T[]>, ms: number) {
  const deadline = Date.now() + ms;
  let dialogs = await list();
  while (dialogs.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    dialogs = await list();
  }
  return dialogs;
}

/** Waits for a recorded signal; a timeout is recorded as a step, not thrown. */
export async function awaitSignal(
  recording: SignalRecording,
  source: SurveySource,
  name: string | RegExp,
  ms: number,
): Promise<boolean> {
  const seen = await until(() => recording.seen(source, name), ms);
  if (!seen) recording.step(timedOutStep, { waitingFor: `${source}:${String(name)}`, ms });
  return seen;
}

export const settle = (ms = 3_000) => new Promise((resolve) => setTimeout(resolve, ms));
