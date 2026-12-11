/** Start live Claude turns from authenticated hooks and committed main prompts (PRD §5.3). */
import { isRecord } from "../../../core/predicates.ts";
import { captureRenderProgress } from "../../../terminal/cursor.ts";
import { isBlock } from "../../hooks/dispatch.ts";
import type { ClaudeHookEvent, ClaudeHookEventFor, ClaudeHookResult } from "../../hooks/index.ts";
import { claudePromptId } from "../../hooks/prompt-id.ts";
import { addBounded } from "../../transcript/prompt-keys.ts";
import { maxIdentifierBytes } from "../../transcript/turn-identity.ts";
import { hasUserPromptContent } from "../../transcript/user-record.ts";
import type { ClaudeRuntimeParts } from "../cleanup.ts";
import { ClaudeTurnEndSession } from "../turn-end-hold.ts";
import { ClaudeNativeTurns } from "./ownership.ts";

/** Only a direct, main-session user row can supply a native turn ID (PRD §5.3). */
function isNativeUserTurn(item: unknown, turnId: string): boolean {
  if (!isRecord(item) || item["type"] !== "user" || item["promptId"] !== turnId) return false;
  if (item["isSidechain"] === true || item["rowSource"] === "local") return false;
  const message = item["message"];
  if (!isRecord(message) || (message["role"] !== undefined && message["role"] !== "user"))
    return false;
  const content = message["content"];
  if (Array.isArray(content) && content.length === 0) {
    if (item["isMeta"] !== true) return true;
    // Claude marks Code Mode's autonomous system poll itself as metadata.
    return (
      message["role"] === "user" &&
      item["rowSource"] === "harness" &&
      item["outsideTextTurn"] === true &&
      item["promptSource"] === "system" &&
      item["turnOrigin"] === "system" &&
      item["turnPromptId"] === turnId
    );
  }
  // Other metadata and nonempty harness notices are turn ephemera.
  return (
    item["isMeta"] !== true && item["rowSource"] !== "harness" && hasUserPromptContent(content)
  );
}

export abstract class ClaudeNativeTurnSession extends ClaudeTurnEndSession {
  protected abstract readonly runtimeParts: Pick<ClaudeRuntimeParts, "turn">;
  readonly nativeTurns = new ClaudeNativeTurns(() =>
    this.emitWarningLater({
      elwoodSessionId: this.elwoodSessionId,
      agent: "claude",
      source: "lifecycle",
      code: "claude_turn_history_full",
      severity: "warning",
      message:
        "Claude turn history is full. New turns rely on the terminal display or caller submission.",
      raw: "",
    }),
  );
  private readonly pendingSubmits = new WeakMap<
    ClaudeHookEvent,
    { readonly order: number; readonly followsEnter: boolean }
  >();
  private readonly pendingByPromptId = new Map<string, number>();
  private readonly declinedSubmits = new Set<string>();
  private submitOrder = 0;
  private acceptedSubmitOrder = 0;
  private unchangedSinceReady = this.stopCompletion.captureSubmissionGeneration();

  get observesNativeTurns(): boolean {
    return this.everReady;
  }

  bindMessageWriteGuard(scanCommitted: () => boolean): void {
    this.controlQueue.captureMessageWriteGuard = () => {
      let noNewOwner = this.nativeTurns.captureIdentifiedStart();
      return (phase) => {
        if (!scanCommitted() || this.nativeTurns.currentTurnId !== undefined) return false;
        if (phase === "enter") noNewOwner = this.nativeTurns.captureIdentifiedStart();
        return phase !== "recovery" || noNewOwner();
      };
    };
  }

  /** Invoked before public status listeners, including ones that synchronously submit input. */
  retireClaudeTurn(): void {
    this.nativeTurns.ended(undefined);
    this.unchangedSinceReady = this.stopCompletion.captureSubmissionGeneration();
  }

  observeClaudeTurnRecord(item: unknown, turnId: string | undefined): void {
    // Each pending callback can still deny its own prompt during a transcript scan.
    if (
      turnId === undefined ||
      this.pendingByPromptId.has(turnId) ||
      this.declinedSubmits.has(turnId)
    )
      return;
    if (isNativeUserTurn(item, turnId)) this.startClaudeTurn(turnId, "transcript_turn_started");
  }

  /** Register screening before transcript or public hook observations can call back into Elwood. */
  observeClaudeSubmit(event: ClaudeHookEventFor<"UserPromptSubmit">): void {
    if (event["agent_id"] !== undefined) return;
    const turnId = claudePromptId(event["prompt_id"]);
    if (turnId !== undefined && Buffer.byteLength(turnId) <= maxIdentifierBytes)
      this.pendingByPromptId.set(turnId, (this.pendingByPromptId.get(turnId) ?? 0) + 1);
    this.submitOrder += 1;
    this.pendingSubmits.set(event, {
      order: this.submitOrder,
      followsEnter: !this.unchangedSinceReady(),
    });
  }

  /** Prevent replayed submits from changing the guidance ledger for the next turn. */
  protected retiredClaudeSubmit(event: ClaudeHookEvent): "fresh" | "stale" | undefined {
    const turnId = claudePromptId(event["prompt_id"]);
    if (turnId === undefined || !this.nativeTurns.isRetired(turnId)) return undefined;
    const submit = this.pendingSubmits.get(event);
    const latestSubmit = submit?.order === this.submitOrder;
    const followsNewEnter = submit?.followsEnter === true;
    const canReclaimLastId = this.nativeTurns.canReclaim(turnId);
    return latestSubmit && followsNewEnter && canReclaimLastId ? "fresh" : "stale";
  }

  observeClaudeTurnHook(event: ClaudeHookEvent): void {
    if (event["agent_id"] !== undefined) return;
    switch (event.hook_event_name) {
      case "PreToolUse":
      case "PostToolUse":
      case "PostToolUseFailure":
      case "PermissionRequest":
        // A concurrent tool result cannot supersede a different identified running turn.
        if (this.status === "ready" || this.nativeTurns.canBindToolTurn)
          this.startClaudeTurn(claudePromptId(event["prompt_id"]), "hook_turn_started");
        break;
    }
  }

  observeClaudeTurnOutcome(event: ClaudeHookEvent, result: ClaudeHookResult): void {
    const blocked = isBlock(result);
    const turnId = claudePromptId(event["prompt_id"]);
    const submit = this.pendingSubmits.get(event);
    if (submit) {
      this.pendingSubmits.delete(event);
      if (turnId !== undefined && Buffer.byteLength(turnId) <= maxIdentifierBytes) {
        const pending = this.pendingByPromptId.get(turnId)!;
        if (pending === 1) this.pendingByPromptId.delete(turnId);
        else this.pendingByPromptId.set(turnId, pending - 1);
        if (blocked) addBounded(this.declinedSubmits, turnId);
        else this.declinedSubmits.delete(turnId);
      }
      // A newer decision only supersedes an older start once it allows a prompt.
      if (!blocked && submit.order > this.acceptedSubmitOrder) {
        this.acceptedSubmitOrder = submit.order;
        this.startClaudeTurn(turnId, "hook_turn_started", submit.followsEnter);
      }
    }
    if (event.hook_event_name === "Stop" && event["agent_id"] === undefined && blocked)
      this.observeUnseenClaudeStop(turnId);
  }

  observeUnseenClaudeStop(turnId: string | undefined): void {
    if (turnId !== undefined && this.status === "ready")
      this.startClaudeTurn(turnId, "hook_turn_started");
  }

  private startClaudeTurn(
    turnId: string | undefined,
    source: "transcript_turn_started" | "hook_turn_started",
    followsEnter = false,
  ): void {
    if (!this.everReady || this.closing.signal.aborted) return;
    if (turnId === undefined && this.status !== "ready") return;
    const replacingOwner =
      this.nativeTurns.currentTurnId !== undefined || this.nativeTurns.ownsGuidanceHold;
    if (!this.nativeTurns.start(turnId, followsEnter)) return;
    // A first ID can corroborate work already on screen. A distinct successor needs its own frame.
    if (this.status === "ready" || replacingOwner)
      this.runtimeParts.turn.resetRenderedWorkForNativeStart(
        replacingOwner ? captureRenderProgress(this.terminal) : undefined,
      );
    // The first identified hook or record can confirm work already seen on screen or at Enter.
    if (this.status === "ready" || (turnId !== undefined && this.status === "running"))
      this.submitEvidence(source);
  }
}
