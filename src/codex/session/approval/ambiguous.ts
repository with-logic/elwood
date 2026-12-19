/** Track hook-only input holds without attributing identical Codex prompts to a native turn (PRD §5.7, C-ATTN-02). */
import type { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import type { SubmissionIdentity } from "../../../runtime/session/submission-ledger.ts";
import type { CodexHookResult } from "../../hooks/index.ts";
import {
  observeInvocation,
  type PermissionInvocations,
  type PermissionTool,
} from "./invocations.ts";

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

  hook(tool: PermissionTool, owner: SubmissionIdentity | undefined) {
    const key = tool.key && JSON.stringify([tool.turnId, tool.key]);
    // A native ID may have gained an owner since its permission request.
    if (tool.hook === "PostToolUse" && key && this.invocations.has(key))
      this.attention.complete(
        observeInvocation(this.invocations, key, "complete"),
        "hook",
        Date.now(),
      );
    if (owner || !this.resolve(tool.turnId)) return;
    if (tool.hook === "PreToolUse") observeInvocation(this.invocations, key, "pre");
    if (tool.hook !== "PermissionRequest") return;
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
