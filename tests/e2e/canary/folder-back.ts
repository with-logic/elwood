/** Check the native destination of Codex's Folder access Back choice (C-E2E-51, C-E2E-57). */
import { CanaryCheckFailure, type RunningStage } from "../../../scripts/canary/stages.ts";
import { isCodexAgentCommandCenter } from "../../../src/codex/workspace-trust/command-center-frame.ts";
import type { CodexSessionApi } from "../../../src/index.ts";
import { waitFor } from "../wait-for.ts";

export async function checkFolderBack(
  session: Pick<CodexSessionApi, "answerDialog" | "listDialogs" | "terminal" | "status">,
): Promise<void> {
  let stage: RunningStage = "decision smoke: Folder access prompt";
  try {
    const trust = await waitFor(
      async () => (await session.listDialogs()).find((dialog) => dialog.kind === "trust"),
      "Folder access",
      45_000,
    );
    stage = "decision smoke: Folder access Back choice";
    const back = trust.choices.find((choice) => choice.label.startsWith("Back"));
    if (back) {
      stage = "decision smoke: Folder access Back answer";
      await session.answerDialog(trust.id, back.id, { timeoutMs: 15_000 });
      stage = "decision smoke: Folder access Back did not open the command center";
      if (session.status === "blocked" && isCodexAgentCommandCenter(session.terminal.snapshot()))
        return;
    }
  } catch {
    // Report the failed stage without including the CLI error or its screen.
  }
  throw new CanaryCheckFailure(stage);
}
