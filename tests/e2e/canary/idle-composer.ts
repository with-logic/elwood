/** Native idle composer evidence after the plain-turn smoke (C-E2E-16, C-E2E-57). */
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { claudeFooterMode } from "../../../src/claude/composer/footer.ts";
import { claudeLastComposerClearance } from "../../../src/claude/composer/last.ts";
import { codexTrustClearance } from "../../../src/codex/screen-table.ts";
import { trustView } from "../../../src/core/trust/view.ts";
import type { ElwoodAgentKind, ElwoodAgentSession } from "../../../src/index.ts";
import { waitFor } from "../wait-for.ts";

const compact = { cols: 100, rows: 6 } as const;

export async function checkIdleComposer(
  agent: ElwoodAgentKind,
  session: Pick<ElwoodAgentSession, "resize" | "status" | "terminal">,
  mark: (stage: RunningStage) => void,
): Promise<void> {
  mark(
    agent === "claude"
      ? "decision smoke: Claude bypass footer"
      : "decision smoke: compact Codex composer",
  );
  if (agent === "codex") await session.resize(compact);
  await waitFor(
    async () => {
      await session.terminal.settled();
      if (session.status !== "ready") return false;
      const frame = session.terminal.snapshot();
      if (agent === "claude") {
        return (
          claudeFooterMode(frame.text) === "⏵⏵ bypass permissions on" &&
          claudeLastComposerClearance(frame.text)
        );
      }
      return (
        frame.cols === compact.cols &&
        frame.rows === compact.rows &&
        !frame.text.includes("OpenAI Codex") &&
        trustView(frame.text, "codex", (text) => codexTrustClearance(text, { cols: frame.cols }))
          .kind === "clear"
      );
    },
    "native idle composer",
    10_000,
  );
}
