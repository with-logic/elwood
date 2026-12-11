/** The isolated workers for the daily real-CLI survey and smoke checks (PRD §12, C-E2E-57). */

const shared = [
  "plain-turn",
  "tool-call",
  "esc-interrupt",
  "rejected-turn",
  "model-and-effort",
  "resume",
  "startup-trust",
];

export type CanaryCase = {
  readonly id: string;
  readonly scenario: string;
} & ({ readonly agent: "claude"; readonly mode: "off" | "on" } | { readonly agent: "codex" });

// Keep the coordinator free of the survey's private-home creation and credential reads.
// The fixture test checks these names against both executable scenario lists.
export const canaryCases: readonly CanaryCase[] = [
  ...[...shared, "ask-user-question", "permission", "background-command"].flatMap((scenario) =>
    (["off", "on"] as const).map((mode) => ({
      id: `claude/${scenario}/${mode}`,
      agent: "claude" as const,
      scenario,
      mode,
    })),
  ),
  ...[...shared, "interrupted-question", "approval", "idle-escape"].map((scenario) => ({
    id: `codex/${scenario}`,
    agent: "codex" as const,
    scenario,
  })),
];
