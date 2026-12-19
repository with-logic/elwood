/** Track hook-only input holds without attributing identical Codex prompts to a native turn (PRD §5.7, C-ATTN-02). */
import type { PermissionAttention } from "../../../runtime/session/permission-attention.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../../runtime/session/submission-ledger.ts";
import type { CodexHookResult } from "../../hooks/index.ts";
import {
  observeInvocation,
  type PermissionInvocations,
  type PermissionTool,
} from "./invocations.ts";
import type { Turn } from "./types.ts";

type RequestOwner = Pick<Turn, "turnId" | "nativeSessionId" | "owner">;
export type PermissionGroup = RequestOwner & {
  readonly enterToken: symbol;
  rolloutPath?: string;
};

export class AmbiguousPermissionRequests {
  private readonly invocations: PermissionInvocations = new Map();
  private readonly attention: PermissionAttention<PermissionGroup>;
  private readonly ledger: SubmissionLedger;
  private readonly resolve: (turnId: string) => SubmissionIdentity | undefined;
  constructor(
    attention: PermissionAttention<PermissionGroup>,
    ledger: SubmissionLedger,
    resolve: (turnId: string) => SubmissionIdentity | undefined,
  ) {
    this.attention = attention;
    this.ledger = ledger;
    this.resolve = resolve;
  }

  get holdsInput(): boolean {
    return this.attention.holdsInput;
  }

  private matches(group: PermissionGroup | undefined, turn: RequestOwner) {
    return (
      group?.owner === turn.owner &&
      group.turnId === turn.turnId &&
      group.nativeSessionId === turn.nativeSessionId &&
      group.enterToken === this.ledger.physicalEnterToken
    );
  }

  /** An accepted Stop cannot retire requests from another Enter or a mixed hold. */
  discardHoldsIfAllMatchStop(turn: Turn) {
    if (this.attention.groups().every((group) => this.matches(group, turn)))
      this.attention.discard();
  }

  private findGroup(request: RequestOwner) {
    return this.attention.groups().find((held) => this.matches(held, request));
  }

  /** Update only this Enter's matching group. Return its last usable hook path
   * when a later hook omits it. A rollout start cannot supply a hook path. */
  observeHookPath(
    turnId: string,
    nativeSessionId: string,
    owner: SubmissionIdentity | undefined,
    path: string | undefined,
  ) {
    if (!this.holdsInput) return;
    const submission = owner ?? this.resolve(turnId);
    if (!submission) return;
    const group = this.findGroup({ owner: submission, nativeSessionId, turnId });
    if (!group) return;
    if (path) group.rolloutPath = path;
    return group.rolloutPath;
  }

  /** After public delivery, recheck ownership before retiring private holds.
   * The caller still decides whether the session can publish readiness. */
  captureEnding(turn: Turn, path: string, at: number) {
    const canReleaseHolds = () =>
      this.attention.acceptsEndingAt(at) &&
      this.attention
        .groups()
        .every((group) => group?.rolloutPath === path && this.matches(group, turn));
    if (!canReleaseHolds()) return;
    return () => {
      if (canReleaseHolds()) this.attention.discard();
    };
  }

  hook(tool: PermissionTool, owner: SubmissionIdentity | undefined, nativeSessionId: string) {
    const key = tool.key && JSON.stringify([tool.turnId, tool.key]);
    // A native ID may have gained an owner since its permission request.
    if (tool.hook === "PostToolUse" && key && this.invocations.has(key))
      this.attention.complete(
        observeInvocation(this.invocations, key, "complete"),
        "hook",
        Date.now(),
      );
    const candidate = !owner && this.resolve(tool.turnId);
    if (!candidate) return;
    if (tool.hook === "PreToolUse") observeInvocation(this.invocations, key, "pre");
    if (tool.hook !== "PermissionRequest") return;
    // PermissionAttention compares groups by reference when collapsing
    // unkeyed holds. Only requests for this same Enter can share that group.
    const request = { owner: candidate, turnId: tool.turnId, nativeSessionId };
    const group = this.findGroup(request) ?? {
      ...request,
      enterToken: this.ledger.physicalEnterToken,
    };
    const settle = this.attention.begin(observeInvocation(this.invocations, key, "request"), {
      group,
      preTool: true,
      // Fresh terminal clearance can retire a hold without granting it turn ownership.
      ownsInvocation: () => true,
    });
    return (result: CodexHookResult): undefined => {
      settle(!(result && "behavior" in result));
    };
  }
}
