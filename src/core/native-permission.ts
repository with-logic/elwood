/** Correlate live, main-session tool approvals from native hooks and transcripts (PRD §5.3). */

import type { ElwoodActivityEvent, ElwoodAgentKind } from "./activity/index.ts";
import { permissionResultRecord } from "./permission-record.ts";
import { PermissionToolCalls, questionToolNames } from "./permission-tool.ts";
import { isRecord } from "./predicates.ts";

type Row = Readonly<Record<string, unknown>>;
type Source = "hook" | "transcript";
type Request = { toolId: string | undefined; shown: boolean; sinceMs: number };
type Turn = { id: string; nativeSessionId: string; path: unknown; ended: boolean };
type Changed = (blocked: boolean, source: Source, endedTurn?: boolean) => void;
type Settle = (result: unknown, sameSubmission: boolean) => void;

export class NativePermissionRequests {
  private readonly nativeSessionId: () => string | null | undefined;
  private readonly changed: Changed;
  private generation = 0;
  private turn: Turn | undefined;
  private calls = new PermissionToolCalls();
  private requests = new Set<Request>();
  private shown = false;

  constructor(nativeSessionId: () => string | null | undefined, changed: Changed) {
    this.nativeSessionId = nativeSessionId;
    this.changed = changed;
  }

  /** The closure belongs to this invocation, even when a different hook finishes first. */
  beginHook(agent: ElwoodAgentKind, event: Row): Settle | undefined {
    const name = event["hook_event_name"];
    const nativeSessionId = event["session_id"];
    const id = event[agent === "claude" ? "prompt_id" : "turn_id"];
    if (
      event["agent_id"] !== undefined ||
      typeof id !== "string" ||
      !id ||
      typeof nativeSessionId !== "string" ||
      !nativeSessionId
    )
      return;
    const expected = this.nativeSessionId() ?? this.turn?.nativeSessionId;
    if (expected !== undefined && expected !== nativeSessionId) return;
    this.observeTurn(name, id, nativeSessionId, event["transcript_path"], expected);
    const turn = this.turn;
    if (!turn || turn.ended || turn.id !== id || turn.path !== event["transcript_path"]) return;
    if (name === "Stop" || name === "StopFailure") {
      const generation = this.generation;
      return (_result, sameSubmission) => {
        if (this.generation === generation && sameSubmission) {
          this.end(turn, "hook", name === "StopFailure");
        }
      };
    }
    return this.toolHook(agent, event, turn);
  }

  private observeTurn(
    name: unknown,
    id: string,
    nativeSessionId: string,
    path: unknown,
    expected: string | undefined,
  ) {
    const start = name === "UserPromptSubmit";
    const selfStarted =
      name === "PreToolUse" && expected !== undefined && (!this.turn || this.turn.ended);
    if (!(start || selfStarted)) return;
    if (this.turn?.id !== id) {
      const blocked = this.shown;
      this.reset();
      this.turn = { id, nativeSessionId, path, ended: false };
      if (blocked) this.changed(false, "hook");
    } else if (start && this.turn.path === path) {
      // Claude also screens guidance under its current prompt ID. Its submit invalidates
      // pending handler authority but cannot dismiss an already-published permission.
      this.generation += 1;
      this.turn.ended = false;
      for (const request of this.requests) if (!request.shown) this.requests.delete(request);
    }
  }

  private toolHook(agent: ElwoodAgentKind, event: Row, turn: Turn): Settle | undefined {
    const name = event["hook_event_name"];
    const tool = event["tool_name"];
    if (typeof tool !== "string" || questionToolNames.has(tool)) return;
    const idField = event["tool_use_id"];
    const toolId = typeof idField === "string" && idField ? idField : undefined;
    if (name === "PreToolUse") this.calls.pre(toolId, event);
    if (name === "PostToolUse" || name === "PostToolUseFailure" || name === "PermissionDenied")
      this.finishTool(toolId, "hook");
    if (name !== "PermissionRequest") return;
    const request = {
      toolId: this.calls.claim(toolId, event, agent),
      shown: false,
      sinceMs: Date.now(),
    };
    this.generation += 1;
    this.requests.add(request);
    return (result) => {
      if (!this.requests.has(request)) return;
      if (
        (isRecord(result) &&
          (result["behavior"] === "allow" ||
            result["behavior"] === "deny" ||
            result["decision"] === "block")) ||
        (this.nativeSessionId() ?? turn.nativeSessionId) !== turn.nativeSessionId
      ) {
        this.requests.delete(request);
        return;
      }
      request.shown = true;
      this.publish("hook");
    };
  }

  observeActivity(event: ElwoodActivityEvent): void {
    const turn = this.turn;
    const row = event.raw;
    if (
      !turn ||
      this.requests.size === 0 ||
      event.source !== "transcript" ||
      event.transcriptPath !== turn.path ||
      !isRecord(row) ||
      (this.nativeSessionId() ?? turn.nativeSessionId) !== turn.nativeSessionId
    )
      return;
    const receipt = permissionResultRecord(event, row, turn);
    if (!receipt) return;
    if (receipt.toolId !== undefined)
      this.finishTool(receipt.toolId, "transcript", receipt.timestampMs);
    else if ([...this.requests].every((r) => receipt.timestampMs >= r.sinceMs))
      this.end(turn, "transcript");
  }

  get holdsInput(): boolean {
    return this.requests.size > 0;
  }

  /** Only the sole invocation present when the native menu appeared can clear with it. */
  captureScreenOwner(): () => boolean {
    const owner = this.requests.size === 1 ? [...this.requests][0] : undefined;
    return () => {
      if (this.requests.size === 0) return true;
      if (!owner || this.requests.size !== 1 || !this.requests.delete(owner)) return false;
      if (owner.toolId !== undefined) this.calls.finish(owner.toolId);
      this.shown = false;
      return true;
    };
  }

  /** Invalidate outstanding callbacks at a turn boundary or shutdown. */
  reset(): void {
    this.generation += 1;
    this.requests.clear();
    this.calls = new PermissionToolCalls();
    this.shown = false;
  }

  private end(turn: Turn, source: Source, endedTurn = true) {
    const blocked = this.shown;
    this.generation += 1;
    this.requests.clear();
    this.shown = false;
    this.calls.endTurn();
    turn.ended = true;
    if (blocked) this.changed(false, source, endedTurn);
  }

  private finishTool(
    toolId: string | undefined,
    source: Source,
    timestampMs = Number.POSITIVE_INFINITY,
  ) {
    if (!(toolId && this.calls.owns(toolId))) return;
    if (source === "hook") this.calls.finish(toolId);
    for (const request of this.requests)
      if (request.toolId === toolId && timestampMs >= request.sinceMs) {
        this.requests.delete(request);
        this.calls.finish(toolId);
      }
    this.publish(source);
  }

  private publish(source: Source) {
    const blocked = [...this.requests].some((request) => request.shown);
    if (this.shown === blocked) return;
    this.shown = blocked;
    this.changed(blocked, source);
  }
}
