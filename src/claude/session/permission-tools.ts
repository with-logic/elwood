/** Match a Claude permission request only to a native invocation in its owning turn (PRD §5.3). */
import { digestPromptChunks } from "../../core/input/prompt-digest.ts";
import { isRecord } from "../../core/predicates.ts";
import type { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";

export function preToolHold(tool: unknown): boolean {
  return tool === "Write" || tool === "Edit" || tool === "Bash";
}

// Hash the complete known input, including field boundaries and replace_all presence.
// Unsupported or oversized inputs still get attention when Claude requests permission.
function fileDigest(tool: string, input: unknown): string | undefined {
  if ((tool !== "Write" && tool !== "Edit") || !isRecord(input)) return;
  const fields =
    tool === "Write" ? ["file_path", "content"] : ["file_path", "old_string", "new_string"];
  const flag = tool === "Edit" && Object.hasOwn(input, "replace_all");
  if (
    (flag && typeof input["replace_all"] !== "boolean") ||
    Object.keys(input).length !== fields.length + Number(flag)
  )
    return;
  const chunks = [flag ? String(input["replace_all"]) : ""];
  for (const key of fields) {
    const value = input[key];
    if (typeof value !== "string" || value.length > 256 * 1024) return;
    chunks.push(String(value.length), ":", value);
  }
  return digestPromptChunks(chunks);
}

type Call = {
  tool: string;
  settle: ReturnType<PermissionAttention["begin"]>;
  digest?: string | undefined;
  since: number;
};

export class ClaudePermissionTools {
  private readonly calls = new Map<string, Call | undefined>();
  private readonly ambiguousFiles = new Set<string>();
  private readonly attention: PermissionAttention;
  constructor(attention: PermissionAttention) {
    this.attention = attention;
  }

  private remember(id: string | undefined, call: Call) {
    if (id) this.calls.set(id, this.calls.has(id) ? undefined : call);
  }

  observe(event: ClaudeHookEvent, inferred?: string, matched?: (id: string) => void) {
    const { hook_event_name: name, tool_name: tool } = event;
    if (typeof tool !== "string" || !tool || tool === "AskUserQuestion") return;
    const id = claudePromptId(event.tool_use_id);
    if (name === "PreToolUse" && preToolHold(tool)) return this.pre(tool, id, event.tool_input);
    if (name === "PostToolUse" || name === "PostToolUseFailure" || name === "PermissionDenied")
      this.complete(id, "hook", Number.POSITIVE_INFINITY, tool);
    if (name !== "PermissionRequest") return;
    const toolId =
      event["tool_use_id"] === undefined
        ? (inferred ?? this.matchFile(tool, event.tool_input))
        : id;
    if (!id && toolId) matched?.(toolId);
    return this.request(tool, toolId);
  }

  private pre(tool: string, id: string | undefined, input: unknown) {
    const settle = this.attention.begin(id, { preTool: true });
    if (!id || this.calls.has(id)) {
      this.ambiguousFiles.add(tool);
      const previous = id && this.calls.get(id);
      if (previous) this.ambiguousFiles.add(previous.tool);
    }
    const call = { tool, settle, since: Date.now(), digest: fileDigest(tool, input) };
    this.remember(id, call);
    return (result: ClaudeHookResult) => {
      if (result && "permissionDecision" in result && result.permissionDecision === "deny") {
        settle(false);
        if (id && this.calls.get(id) === call) this.calls.delete(id);
      }
    };
  }

  private request(tool: string, toolId: string | undefined) {
    const entry = toolId ? this.calls.get(toolId) : undefined;
    const pre = entry?.tool === tool ? entry.settle : undefined;
    const ownId = toolId && !this.calls.has(toolId) ? toolId : undefined;
    const settle = pre ?? this.attention.begin(ownId);
    const call = { tool, settle, since: Date.now() };
    this.remember(ownId, call);
    return (result: ClaudeHookResult) => {
      const decided = !!result && "behavior" in result;
      if (decided && ownId && this.calls.get(ownId) === call) this.calls.delete(ownId);
      if (!(decided && pre)) settle(!decided);
    };
  }

  private matchFile(tool: string, input: unknown): string | undefined {
    if (this.calls.size > 64 || this.ambiguousFiles.has(tool)) return;
    const digest = fileDigest(tool, input);
    if (!digest) return;
    let match: string | undefined;
    for (const [id, call] of this.calls) {
      if (call?.tool !== tool || call.digest !== digest) continue;
      if (match) return;
      match = id;
    }
    return match;
  }

  complete(id: string | undefined, source: "hook" | "transcript", time: number, tool?: string) {
    if (!id) return;
    const call = this.calls.get(id);
    if (!call || (tool !== undefined && tool !== call.tool)) return;
    if (time >= call.since) this.calls.delete(id);
    this.attention.complete(id, source, time);
  }
}
