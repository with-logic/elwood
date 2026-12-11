/** Check the native destination of Codex's Folder access Back choice (C-E2E-51, C-E2E-57). */
import { CanaryCheckFailure } from "../../../scripts/canary/stages.ts";
import { isCodexAgentCommandCenter } from "../../../src/codex/workspace-trust/command-center-frame.ts";
import type { CodexSessionApi } from "../../../src/index.ts";
import { waitFor } from "../wait-for.ts";

export async function checkFolderBack(
  session: Pick<CodexSessionApi, "answerDialog" | "listDialogs" | "terminal" | "status">,
): Promise<void> {
  try {
    const trust = await waitFor(
      async () => (await session.listDialogs()).find((dialog) => dialog.kind === "trust"),
      "Folder access",
      45_000,
    );
    const back = trust.choices.find((choice) => choice.label.startsWith("Back"));
    if (back) {
      await session.answerDialog(trust.id, back.id, { timeoutMs: 15_000 });
      if (session.status === "blocked" && isCodexAgentCommandCenter(session.terminal.snapshot()))
        return;
    }
  } catch {
    // The canary reports a fixed reason without account or screen content.
  }
  throw new CanaryCheckFailure(
    "decision smoke: Folder access Back did not open the command center",
  );
}
