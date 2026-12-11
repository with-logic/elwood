/** Test harness for bridge settlements and matching Claude transcript records. */
import { ClaudeQuestionAdapter } from "../../../src/claude/questions/index.ts";
import type { ElwoodActivityEvent } from "../../../src/core/activity/index.ts";
import type { ElwoodQuestionEvent } from "../../../src/core/questions/types.ts";
import { registry } from "./helpers.ts";
import { TestClaudeQuestionHookGate } from "./hook-bridge-helpers.ts";
import { nativeHook } from "./lifecycle-helpers.ts";

export function ownershipHarness() {
  const requests = registry();
  const gate = new TestClaudeQuestionHookGate(new ClaudeQuestionAdapter(requests));
  const events: ElwoodQuestionEvent[] = [];
  requests.onEvent((event) => events.push(event));
  function allow(event: ElwoodActivityEvent) {
    gate.observe(event);
    gate.resolveHookResult(event.raw, undefined);
  }
  return { requests, gate, events, allow };
}

export function transcriptResult(
  toolUseId: string,
  turnId?: string,
  transcriptPath = "/question",
  isError = true,
) {
  return {
    ...nativeHook(),
    source: "transcript",
    kind: "tool_result",
    toolUseId,
    transcriptPath,
    ...(turnId === undefined ? {} : { turnId }),
    raw: {
      message: { content: [{ type: "tool_result", tool_use_id: toolUseId, is_error: isError }] },
    },
  } as const;
}
