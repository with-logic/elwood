/** Native idle composer evidence after the plain-turn smoke (C-E2E-16, C-E2E-57). */
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { claudeFooterMode } from "../../../src/claude/composer/footer.ts";
import { claudeLastComposerClearance } from "../../../src/claude/composer/last.ts";
import { codexTrustClearance } from "../../../src/codex/screen-table.ts";
import { trustView } from "../../../src/core/trust/view.ts";
import type { ElwoodAgentKind, ElwoodAgentSession } from "../../../src/index.ts";
import type { TerminalSnapshot } from "../../../src/terminal/snapshot.ts";
import { waitFor } from "../wait-for.ts";

const compact = { cols: 100, rows: 6 } as const;

export async function checkIdleComposer(
  agent: ElwoodAgentKind,
  session: Pick<ElwoodAgentSession, "resize" | "status" | "terminal">,
  mark: (stage: RunningStage) => void,
): Promise<void> {
  let matches: (frame: TerminalSnapshot) => boolean;
  switch (agent) {
    case "claude":
      mark("decision smoke: Claude bypass footer");
      matches = (frame) =>
        claudeFooterMode(frame.text) === "⏵⏵ bypass permissions on" &&
        claudeLastComposerClearance(frame.text);
      break;
    case "codex":
      mark("decision smoke: compact Codex composer");
      await session.resize(compact);
      matches = (frame) =>
        frame.cols === compact.cols &&
        frame.rows === compact.rows &&
        !frame.text.includes("OpenAI Codex") &&
        trustView(frame.text, "codex", (text) => codexTrustClearance(text, { cols: frame.cols }))
          .kind === "clear";
      break;
    default:
      throw new Error(`Unsupported canary adapter: ${agent satisfies never}`);
  }
  await waitFor(
    async () => {
      await session.terminal.settled();
      return session.status === "ready" && matches(session.terminal.snapshot());
    },
    "native idle composer",
    10_000,
  );
}
