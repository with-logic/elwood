/** The PRD §12 reporter passes only fixed failure stages through the child exit status. */
export const failureStages = {
  20: "survey",
  21: "decision smoke",
  22: "skipped",
} as const;

export type RunningStage = Exclude<(typeof failureStages)[keyof typeof failureStages], "skipped">;
