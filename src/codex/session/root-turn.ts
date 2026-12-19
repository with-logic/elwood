/** Native root ownership and pending completion evidence (PRD §7A.3). */
import type { SubmissionIdentity } from "../../runtime/session/submission-ledger.ts";
import type { CodexRolloutBoundary } from "../transcript/rollout-boundary.ts";

export type End = Extract<CodexRolloutBoundary, { phase: "end" }>;
type Ending = {
  reportedHold?: true;
  readonly cause: End["type"];
  finalize: (() => void) | undefined;
};
export type RootTurn = {
  readonly turnId: string;
  readonly owner: SubmissionIdentity;
  sharedEnter?: SubmissionIdentity;
  submitted?: true;
  verified: boolean;
  ended: boolean;
  ending: Ending | undefined;
};
