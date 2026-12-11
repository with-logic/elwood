/** Rollout approval transitions preserve listener isolation and failure ordering (C-ATTN-02, C-API-65). */
import { afterEach, expect, test, vi } from "vitest";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { approvalCompletion, approvalRequest } from "../helpers/codex-approval-survey.ts";
import {
  preparePermissionReplay,
  resetPermissionReplay,
} from "../helpers/codex-permission-replay.ts";

afterEach(resetPermissionReplay);

const privateError = new Error("private listener message");
test.each([
  [
    "throw",
    () => {
      throw privateError;
    },
  ],
  ["reject", () => Promise.reject(privateError)],
] as const)("C-ATTN-02 contains a status listener that will %s during native clearance", async (_name, fail) => {
  const { session, dispatch, append } = await preparePermissionReplay();
  try {
    await dispatch(approvalRequest);
    expect(session.status).toBe("blocked");
    const events: string[] = [];
    const warnings: ElwoodWarningEvent[] = [];
    session.on("warning", (event) => warnings.push(event));
    const off = session.on("status", ({ status }) => {
      events.push(status);
      return fail();
    });
    session.on("codex:transcript", () => {
      events.push("raw");
      throw new Error("private transcript listener");
    });
    session.on("activity", (event) => {
      if (event.source === "transcript") events.push(event.kind);
    });

    append(approvalCompletion, {
      type: "task_complete",
      turn_id: approvalRequest["turn_id"],
      error: { message: "private provider message" },
    });
    expect(session.status).toBe("ready");
    expect(events).toEqual(["running", "raw", "other", "raw", "other", "turn_failure", "ready"]);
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
