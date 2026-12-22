/** Keep one Codex prompt in the write slot until native submit and composer clearance (C-API-81). */

import type { RetainedPrompt } from "../../core/delivery/retained-prompt.ts";
import { throwIfInputAborted } from "../../core/input/abort.ts";
import { submittedComposer } from "../../core/input/composer-cleanup.ts";
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { RenderWakeup } from "../../core/input/render-wakeup.ts";
import { captureNativePaintGeneration, subscribeRender } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { watchCallerDiscard } from "./queued-draft-recovery.ts";

const retryDelaysMs = [3_000, 4_000, 5_000] as const;
const reportAfterMs = 15_000;

function backoff(
  terminal: ElwoodTerminal,
  retry: PreparedPaste["retryRetainedEnter"],
  firstPaint: () => number | undefined,
) {
  let attempts = 0;
  let retryAt = performance.now() + retryDelaysMs[0];
  let fresh = firstPaint;
  const wakeAt = () =>
    attempts < retryDelaysMs.length && retryAt > performance.now()
      ? retryAt
      : Number.POSITIVE_INFINITY;
  const attempt = async (signal: AbortSignal, authorized: () => boolean) => {
    if (!retry || attempts >= retryDelaysMs.length || performance.now() < retryAt) return;
    const ready = () => fresh() !== undefined && authorized();
    let afterKey = fresh;
    if (
      await retry(signal, ready, () => {
        afterKey = captureNativePaintGeneration(terminal);
      })
    ) {
      fresh = afterKey;
      attempts += 1;
      retryAt = performance.now() + (retryDelaysMs[attempts] ?? 0);
    }
  };
  return { attempt, wakeAt };
}

export async function settleRetainedDelivery(
  terminal: ElwoodTerminal,
  draft: { cleared: () => boolean; paintedAfterSubmit: () => number | undefined },
  signal: AbortSignal,
  prompt: RetainedPrompt,
  prepared: PreparedPaste,
): Promise<void> {
  const queue = prepared.queuedDraft ? prepared.queue : undefined;
  if (queue)
    watchCallerDiscard(terminal, queue, () => !(signal.aborted || prompt.accepted.aborted));
  const isEmpty = queue?.cleared ?? draft.cleared;
  const frames = new RenderWakeup((wake) => {
    prepared.queue?.recovery?.setRetainedWakeup(wake);
    prompt.accepted.addEventListener("abort", wake, { once: true });
    const unsubscribe = subscribeRender(terminal, wake);
    return () => {
      unsubscribe();
      prompt.accepted.removeEventListener("abort", wake);
    };
  });
  const retry = backoff(terminal, prepared.retryRetainedEnter, draft.paintedAfterSubmit);
  const reportAt = performance.now() + reportAfterMs;
  let reported = false;
  let clearedOnce = false;
  try {
    for (;;) {
      frames.consume();
      throwIfInputAborted(signal);
      const cleared = isEmpty();
      clearedOnce ||= cleared;
      if (prompt.accepted.aborted && cleared) break;
      if (!reported && performance.now() >= reportAt) {
        reported = true;
        prompt.blocked(cleared ? "confirmation-pending" : "draft-retained");
      }
      const canRetry = () => !(prompt.accepted.aborted || clearedOnce || isEmpty());
      await retry.attempt(signal, canRetry);
      throwIfInputAborted(signal);
      const deadline = reported ? Number.POSITIVE_INFINITY : reportAt;
      const wait = Math.min(deadline, retry.wakeAt()) - performance.now();
      await frames.wait(signal, Number.isFinite(wait) ? Math.max(wait, 0) : undefined);
    }
  } finally {
    frames.dispose();
  }
  submittedComposer(terminal);
}
