/** Retain path and invocation evidence until Codex identifies a root turn (PRD §5.7). */
import type { SubmissionLedger } from "../../../runtime/session/submission-ledger.ts";
import type { CodexHookEvent } from "../../hooks/index.ts";
import type { CodexNativeTurns } from "../native-turns.ts";
import { observeInvocation, type PermissionInvocations } from "./invocations.ts";

const maxEarlyTurns = 64;
type EarlyTurn = {
  path?: string;
  readonly nativeSessionId: string;
  readonly enterToken: symbol;
  readonly invocations: PermissionInvocations;
};

export class EarlyPermissionHooks {
  private readonly recent = new Map<string, EarlyTurn>();
  private readonly ledger: SubmissionLedger;
  private readonly turns: CodexNativeTurns;
  constructor(ledger: SubmissionLedger, turns: CodexNativeTurns) {
    this.ledger = ledger;
    this.turns = turns;
  }

  observe(
    event: Extract<CodexHookEvent, { turn_id: string }>,
    path: string | undefined,
    key?: string,
  ) {
    const { session_id: nativeSessionId, turn_id: turnId, hook_event_name: name } = event;
    if (!this.turns.acceptsRootTurnId(turnId)) return;
    if (!(path || key)) return;
    const early: EarlyTurn = this.take(nativeSessionId, turnId) ?? {
      nativeSessionId,
      enterToken: this.ledger.physicalEnterToken,
      invocations: new Map(),
    };
    if (path) early.path = path;
    if (key) {
      const phase =
        name === "PreToolUse" ? "pre" : name === "PermissionRequest" ? "request" : "complete";
      observeInvocation(early.invocations, key, phase);
    }
    this.recent.set(turnId, early);
    if (this.recent.size > maxEarlyTurns) this.recent.delete(this.recent.keys().next().value!);
  }

  take(nativeSessionId: string, turnId: string) {
    const entry = this.recent.get(turnId);
    this.recent.delete(turnId);
    return entry?.nativeSessionId === nativeSessionId &&
      entry.enterToken === this.ledger.physicalEnterToken
      ? entry
      : undefined;
  }
}
