/** The isolated workers for the daily real-CLI survey and smoke checks (PRD §12, C-E2E-57). */

import type { ElwoodAgentKind } from "../../../src/core/activity/index.ts";

const sharedScenarioNames = [
  "plain-turn",
  "tool-call",
  "esc-interrupt",
  "rejected-turn",
  "model-and-effort",
  "resume",
  "startup-trust",
] as const;
const claudeScenarioNames = [
  ...sharedScenarioNames,
  "ask-user-question",
  "permission",
  "background-command",
] as const;
const codexScenarioNames = [
  ...sharedScenarioNames,
  "interrupted-question",
  "approval",
  "idle-escape",
] as const;

// Keep the coordinator free of the survey's private-home creation and credential reads.
// The fixture test checks these names against both executable scenario lists.
const casesByAgent = {
  claude: claudeScenarioNames.flatMap((scenario) =>
    (["off", "on"] as const).map(
      (mode) =>
        ({
          id: `claude/${scenario}/${mode}`,
          agent: "claude",
          scenario,
          mode,
        }) as const,
    ),
  ),
  codex: codexScenarioNames.map(
    (scenario) =>
      ({
        id: `codex/${scenario}`,
        agent: "codex",
        scenario,
      }) as const,
  ),
} satisfies {
  [Agent in ElwoodAgentKind]: readonly {
    readonly agent: Agent;
    readonly id: string;
    readonly scenario: string;
    readonly mode?: string;
  }[];
};

export const canaryCases = Object.values(casesByAgent).flat();

export type CanaryCase = (typeof canaryCases)[number];
