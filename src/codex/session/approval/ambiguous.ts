/** Track hook-only input holds without attributing identical Codex prompts to a native turn (PRD §5.7, C-ATTN-02). */
import type { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import type { SubmissionIdentity } from "../../../runtime/session/submission-ledger.ts";
import type { CodexHookEvent, CodexHookResult } from "../../hooks/index.ts";
import { invocationKey, observeInvocation, type PermissionInvocations } from "./invocations.ts";

export class AmbiguousPermissionRequests {
  private readonly invocations: PermissionInvocations = new Map();
  private readonly attention: PermissionAttention;
  private readonly resolve: (turnId: string) => SubmissionIdentity | undefined;
  constructor(
    attention: PermissionAttention,
    resolve: (turnId: string) => SubmissionIdentity | undefined,
  ) {
    this.attention = attention;
    this.resolve = resolve;
  }

  hook(
    event: Extract<CodexHookEvent, { tool_name: string; turn_id: string }>,
    inferredToolUseId: string | undefined,
    owner: SubmissionIdentity | undefined,
  ) {
    const toolKey = invocationKey(event.tool_name, event.tool_use_id ?? inferredToolUseId);
    const key = toolKey && JSON.stringify([event.turn_id, toolKey]);
    // A native ID may have gained an owner since its permission request.
    if (event.hook_event_name === "PostToolUse" && key && this.invocations.has(key))
      this.attention.complete(
        observeInvocation(this.invocations, key, "complete"),
        "hook",
        Date.now(),
      );
    if (owner || !this.resolve(event.turn_id)) return;
    if (event.hook_event_name === "PreToolUse") observeInvocation(this.invocations, key, "pre");
    if (event.hook_event_name !== "PermissionRequest") return;
    const settle = this.attention.begin(observeInvocation(this.invocations, key, "request"), {
      preTool: true,
      // Fresh terminal clearance can retire a hold without granting it turn ownership.
      ownsInvocation: () => true,
    });
    return (result: CodexHookResult): undefined => {
      settle(!(result && "behavior" in result));
    };
  }
}
