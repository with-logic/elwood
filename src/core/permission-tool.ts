/** Match PermissionRequest to a PreToolUse input when the CLI omits its tool ID (PRD §5.3). */
import { isDeepStrictEqual } from "node:util";
import type { ElwoodAgentKind } from "./activity/index.ts";
import { isRecord } from "./predicates.ts";

export const questionToolNames = new Set([
  "AskUserQuestion",
  "request_user_input",
  "request_user_input_async",
  "unknown:request_user_input",
  "unknown:request_user_input_async",
]);

export function matchingPermissionTool(
  request: Readonly<Record<string, unknown>>,
  pre: Readonly<Record<string, unknown>>,
  agent: ElwoodAgentKind,
): boolean {
  const input = request["tool_input"];

  if (pre["tool_name"] !== request["tool_name"]) return false;
  if (isDeepStrictEqual(pre["tool_input"], input)) return true;
  // Codex adds its escalation justification as description on the PermissionRequest.
  if (agent !== "codex" || !isRecord(input) || typeof input["description"] !== "string")
    return false;
  const { description: _description, ...rest } = input;
  return isDeepStrictEqual(pre["tool_input"], rest);
}

type Row = Readonly<Record<string, unknown>>;
type Call = { pre: Row | undefined; claimed: boolean; reused: boolean };

/** A native tool ID identifies an invocation only until the same turn reuses it. */
export class PermissionToolCalls {
  private readonly calls = new Map<string, Call>();
  private overflow = false;

  pre(id: string | undefined, event: Row) {
    // An unidentified concurrent call makes any inferred tool ownership ambiguous.
    if (id === undefined) this.overflow = true;
    else this.register(id, event);
  }

  claim(nativeId: string | undefined, request: Row, agent: ElwoodAgentKind): string | undefined {
    if (this.overflow) return;
    let id = nativeId;
    if (id === undefined) {
      const matches = [...this.calls].filter(
        ([, call]) => call.pre && matchingPermissionTool(request, call.pre, agent),
      );
      if (matches.length !== 1) return;
      id = matches[0]![0];
    }
    const existing = this.calls.get(id);
    const call = existing?.pre && !existing.claimed ? existing : this.register(id, undefined);
    if (!call || call.reused) return;
    call.claimed = true;
    return id;
  }

  finish(id: string): void {
    this.calls.get(id)!.pre = undefined;
  }
  endTurn(): void {
    for (const call of this.calls.values()) call.pre = undefined;
  }
  owns(id: string): boolean {
    return !this.overflow && this.calls.get(id)?.reused === false;
  }
  private register(id: string, pre: Row | undefined): Call | undefined {
    // Evicting one entry could turn two identical commands into a false unique match.
    if (this.calls.size >= 64) this.overflow = true;
    if (this.overflow) return;
    const call = { pre, claimed: false, reused: this.calls.has(id) };
    this.calls.set(id, call);
    return call;
  }
}
