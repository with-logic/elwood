/** Match a Claude permission request only to a native invocation in its owning turn (PRD §5.3). */
import { digestPromptChunks } from "../../core/input/prompt-digest.ts";
import { isRecord } from "../../core/predicates.ts";
import type { PermissionAttention } from "../../runtime/session/permission-attention.ts";
import type { ClaudeHookEvent, ClaudeHookResult } from "../hooks/index.ts";
import { claudePromptId } from "../hooks/prompt-id.ts";

// Limit digest work per string and per set of outstanding candidates. Explicit IDs still work.
const maxFileFieldCodeUnits = 256 * 1024;
const maxFileInferenceCalls = 64;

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
    if (typeof value !== "string" || value.length > maxFileFieldCodeUnits) return;
    chunks.push(String(value.length), ":", value);
  }
  return digestPromptChunks(chunks);
}

type Call = {
  tool: string;
  settle: ReturnType<PermissionAttention["begin"]>;
  digest?: string | undefined;
  startedAtMs: number;
};

export class ClaudePermissionTools {
  private readonly calls = new Map<string, Call | undefined>();
  private readonly ambiguousToolNames = new Set<string>();
  private readonly attention: Pick<PermissionAttention, "begin" | "complete">;
  constructor(attention: Pick<PermissionAttention, "begin" | "complete">) {
    this.attention = attention;
  }

  private remember(id: string | undefined, call: Call) {
    if (id) this.calls.set(id, this.calls.has(id) ? undefined : call);
  }

  /** For a tool start or permission request, settle with the hook result after arbitration. */
  observe(event: ClaudeHookEvent, inferred?: string, matched?: (id: string) => void) {
    const { hook_event_name: name, tool_name: tool } = event;
    if (typeof tool !== "string" || !tool || tool === "AskUserQuestion") return;
    const nativeToolUseId = claudePromptId(event.tool_use_id);
    if (name === "PreToolUse" && preToolHold(tool))
      return this.pre(tool, nativeToolUseId, event.tool_input);
    // Completion hooks carry a native invocation ID but no timestamp.
    if (name === "PostToolUse" || name === "PostToolUseFailure" || name === "PermissionDenied")
      this.complete(nativeToolUseId, "hook", Number.POSITIVE_INFINITY, tool);
    if (name !== "PermissionRequest") return;
    const toolId =
      event["tool_use_id"] === undefined
        ? (inferred ?? this.matchFile(tool, event.tool_input))
        : nativeToolUseId;
    if (!nativeToolUseId && toolId) matched?.(toolId);
    return this.request(tool, toolId);
  }

  private pre(tool: string, id: string | undefined, input: unknown) {
    const settle = this.attention.begin(id, { preTool: true });
    if (!id || this.calls.has(id)) {
      this.ambiguousToolNames.add(tool);
      const previous = id && this.calls.get(id);
      if (previous) this.ambiguousToolNames.add(previous.tool);
    }
    const call = { tool, settle, startedAtMs: Date.now(), digest: fileDigest(tool, input) };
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
    const call = { tool, settle, startedAtMs: Date.now() };
    this.remember(ownId, call);
    return (result: ClaudeHookResult) => {
      const decided = !!result && "behavior" in result;
      if (decided && ownId && this.calls.get(ownId) === call) this.calls.delete(ownId);
      if (!(decided && pre)) settle(!decided);
    };
  }

  private matchFile(tool: string, input: unknown): string | undefined {
    if (this.calls.size > maxFileInferenceCalls || this.ambiguousToolNames.has(tool)) return;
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

  complete(
    id: string | undefined,
    source: "hook" | "transcript",
    evidenceTimeMs: number,
    tool?: string,
  ) {
    if (!id) return;
    const call = this.calls.get(id);
    if (!call || (tool !== undefined && tool !== call.tool)) return;
    if (evidenceTimeMs >= call.startedAtMs) this.calls.delete(id);
    this.attention.complete(id, source, evidenceTimeMs);
  }
}
