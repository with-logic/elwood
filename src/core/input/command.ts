/** Queue-owned command writes use separate text and Enter dispatches (PRD §5.3). */
import { type InputTerminal, waitForInput, writeWhenSafe } from "./abort.ts";
import { requestComposerCleanup, stageComposer, submittedComposer } from "./composer-cleanup.ts";
import type { PasteGuard } from "./paste-guard.ts";

/** Codex slash-command popups can swallow Enter in the same PTY chunk as command text. */
export async function writeCommand(
  terminal: InputTerminal,
  input: string,
  delayMs: number,
  guard?: PasteGuard,
  signal?: AbortSignal,
): Promise<void> {
  const textGuard = {
    blocked: () => guard?.blocked?.() === true || guard?.blockedForCommand?.() === true,
  };
  await writeWhenSafe(terminal, textGuard, signal, () => {
    guard?.beforeCommand?.();
    stageComposer(terminal, input);
    return terminal.sendInput(input);
  });
  try {
    await waitForInput(delayMs, signal);
    await writeWhenSafe(terminal, guard, signal, () => terminal.sendInput("\r"));
    submittedComposer(terminal);
  } catch (error) {
    if (signal?.aborted) await requestComposerCleanup(terminal, guard?.blocked);
    throw error;
  }
}
