/** Rollout approval transitions preserve listener isolation and failure ordering (C-ATTN-02, C-API-65). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { approvalCompletion, approvalRequest } from "../helpers/codex-approval-survey.ts";
import {
  preparePermissionReplay,
  resetPermissionReplay,
} from "../helpers/codex-permission-replay.ts";

afterEach(resetPermissionReplay);

test.each([
  "throw",
  "reject",
] as const)("C-ATTN-02 contains a status listener that will %s during native clearance", async (mode) => {
  const { session, dispatch, append } = await preparePermissionReplay();
  try {
    await dispatch(approvalRequest);
    expect(session.status).toBe("blocked");
    const events: string[] = [];
    const warnings: ElwoodWarningEvent[] = [];
    session.on("warning", (event) => warnings.push(event));
    const off = session.on("status", ({ status }) => {
      events.push(status);
      const error = new Error("private listener message");
      if (mode === "throw") throw error;
      return Promise.reject(error);
    });
    session.on("codex:transcript", () => {
      events.push("raw");
      throw new Error("private transcript listener");
    });
    session.on("activity", (event) => {
      if (event.source === "transcript") events.push(event.kind);
    });

    append(approvalCompletion);
    expect(session.status).toBe("running");
    events.length = 0;
    append({
      type: "task_complete",
      turn_id: approvalRequest["turn_id"],
      error: { message: "private provider message" },
    });
    expect(session.status).toBe("ready");
    expect(events[0]).toBe("raw");
    expect(events.slice(-2)).toEqual(["turn_failure", "ready"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(warnings.map((w) => w.code).sort()).toEqual([
      "codex_transcript_turn_observer_error",
      "transcript_listener_error",
    ]);
    expect(JSON.stringify(warnings)).not.toContain("private");
    off();
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
