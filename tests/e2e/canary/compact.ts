/** Check native compaction after the model survey's two turns (PRD §12, C-API-22). */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The canary worker calls this from its Node test.
import assert from "node:assert/strict";
import type { RunningStage } from "../../../scripts/canary/stages.ts";
import { type E2eSession, eventSource } from "../session-events.ts";

/** Observe fresh callbacks during compact() on the survey's existing conversation. */
export async function verifyCompaction(
  session: E2eSession,
  agent: "claude" | "codex",
  mark: (stage: RunningStage) => void,
): Promise<void> {
  mark("decision smoke: native compaction");
  const hooks: string[] = [];
  const unsubscribe = eventSource(session).on("hook", (event) => {
    if (event.hook_event_name === "PreCompact" || event.hook_event_name === "PostCompact")
      hooks.push(event.hook_event_name);
  });
  try {
    await session.compact({ timeoutMs: 60_000 });
    assert.ok(hooks.includes("PostCompact"), "compaction finished without PostCompact");
    if (agent === "claude")
      assert.ok(hooks.includes("PreCompact"), "Claude compaction finished without PreCompact");
  } finally {
    unsubscribe();
  }
}
