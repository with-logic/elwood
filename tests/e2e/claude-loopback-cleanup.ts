/** Release the native loopback fixture after checking process exit (PRD §12). */
import { rmSync } from "node:fs";
import { type CleanupStep, runWithCleanup } from "./cleanup-steps.ts";

export async function closeClaudeLoopback(
  root: string,
  stopSession: CleanupStep,
  confirmPtyExit: CleanupStep,
  release: readonly CleanupStep[],
): Promise<void> {
  let stopped = false;
  await runWithCleanup(async () => {
    try {
      await runWithCleanup(stopSession, [confirmPtyExit]);
      stopped = true;
    } catch (error) {
      throw new Error(`Could not confirm Claude loopback exit. Retained ${root}.`, {
        cause: error,
      });
    }
  }, [
    ...release,
    () => {
      if (stopped) rmSync(root, { recursive: true, force: true });
    },
  ]);
}
