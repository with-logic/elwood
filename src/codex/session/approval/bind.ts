/** Bind Codex permission attention and turn submission for this session (PRD §5.3/§5.7, C-ATTN-02). */
import type { RenderedObservers } from "../../../core/rendered-observers.ts";
import { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import { bindTurnSubmission } from "../../../runtime/session/turn-submission.ts";
import { codexApprovalRuleId } from "../../screen-table.ts";
import type { CodexSessionImpl } from "../instance.ts";
import { AmbiguousPermissionRequests, type PermissionGroup } from "./ambiguous.ts";
import { CodexApprovals } from "./index.ts";

export function bindCodexTurnObservers(
  session: CodexSessionImpl,
  observers: RenderedObservers<"codex">,
) {
  const attention = new PermissionAttention(session, observers, codexApprovalRuleId);
  const unattributed = new PermissionAttention<PermissionGroup>(session, observers);
  session.permissionAttention = {
    get holdsInput() {
      return attention.holdsInput || unattributed.holdsInput;
    },
    observeScreen(screen, idleComposer) {
      // Recheck after the frame observer publishes all live input gates.
      if (session.retryHeldEnd) queueMicrotask(session.retryHeldEnd);
      unattributed.observeScreen(screen, idleComposer);
      return attention.observeScreen(screen, idleComposer);
    },
  };
  session.approvals = new CodexApprovals(
    attention,
    session.rootNativeSessionId,
    session.resolvePermissionOwner,
    new AmbiguousPermissionRequests(
      unattributed,
      session.submissionLedger,
      session.ambiguousPermissionOwner,
    ),
  );
  return bindTurnSubmission(session, observers);
}
