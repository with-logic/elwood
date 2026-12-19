/** Internal identities and callbacks for Codex permission hooks (PRD §5.7). */
import type { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import type { SubmissionIdentity } from "../../../runtime/session/submission-ledger.ts";
import type { CodexHookResult } from "../../hooks/index.ts";
import type { PermissionInvocations } from "./invocations.ts";

export type Turn = {
  owner: SubmissionIdentity;
  turnId: string;
  nativeSessionId: string;
  rolloutPath: string | undefined;
  invocations: PermissionInvocations;
  finalizerRevision: number; // Supersedes pending Stop and rollout finalizers.
};

export type ApprovalAttention = Pick<
  PermissionAttention,
  "begin" | "complete" | "discard" | "end" | "holdsInput" | "tracksTurnEnd" | "acceptsEndingAt"
>;
/** An unmatched Stop can be vetoed with the reason to record in status decisions. */
export const permissionStopReason = "a permission held input during Stop";
export type HookFinalizer = (
  result: CodexHookResult,
) => boolean | typeof permissionStopReason | undefined;
