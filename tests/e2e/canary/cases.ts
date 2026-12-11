/** The isolated workers for the daily real-CLI survey and smoke checks (PRD §12, C-E2E-57). */

const shared = [
  "plain-turn",
  "tool-call",
  "esc-interrupt",
  "rejected-turn",
  "model-and-effort",
  "resume",
  "startup-trust",
] as const;
const claude = [...shared, "ask-user-question", "permission", "background-command"] as const;
const codex = [...shared, "interrupted-question", "approval", "idle-escape"] as const;

// Keep the coordinator free of the survey's private-home creation and credential reads.
// The fixture test checks these names against both executable scenario lists.
export const canaryCases = [
  ...claude.flatMap((scenario) =>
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
  ...codex.map(
    (scenario) =>
      ({
        id: `codex/${scenario}`,
        agent: "codex",
        scenario,
      }) as const,
  ),
] as const;

export type CanaryCase = (typeof canaryCases)[number];
