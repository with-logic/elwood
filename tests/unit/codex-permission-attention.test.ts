/** An in-turn Bash approval retains user control of the PTY until the native invocation ends (C-ATTN-01/02). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/index.ts";
import { startCodex } from "../../src/index.ts";
import * as codex from "../codex/helpers.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";

type Signal = { source: string; name: string; detail: Record<string, unknown> };
const survey: Signal[] = readFileSync(
  new URL("../fixtures/codex-0.175.0/signals/approval.jsonl", import.meta.url),
  "utf8",
)
  .trimEnd()
  .split("\n")
  .map((line) => JSON.parse(line));
const request = survey.findIndex(
  (row) => row.source === "hook" && row.name === "PermissionRequest",
);
const completion = survey
  .slice(request + 1)
  .find((row) => row.name === "event_msg/item_completed")!.detail;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  codex.resetFakes();
});

async function replay(decision?: "allow" | "deny", verified = true) {
  codex.installFakes();
  const cwd = codex.tempDir();
  const path = join(cwd, "session.jsonl");
  writeFileSync(
    path,
    codex.rolloutHeader(verified ? String(survey[request]!.detail["session_id"]) : "unrelated"),
  );
  const captureWatcher = vi.spyOn(CodexTranscriptWatcher.prototype, "observe");
  const session = await startCodex({
    cwd,
    hooks: { PermissionRequest: () => decision && { behavior: decision } },
  });
  const pty = codex.ptys[0]!;
  const attention: string[] = [];
  session.on("activity", (event) => {
    if (event.kind === "attention") attention.push(`${event.source}:${event.label}`);
  });
  vi.useFakeTimers();
  const dispatch = (detail: Record<string, unknown>) =>
    pty.dispatchHook(session.elwoodSessionId, { ...detail, cwd, transcript_path: path });
  try {
    for (const { source, name, detail } of survey.slice(0, request)) {
      if (source !== "hook") continue;
      if (name === "UserPromptSubmit") {
        codex.showComposer(pty);
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
        const submit = session.sendPrompt(String(detail["prompt"]));
        await vi.advanceTimersByTimeAsync(500);
        await submit;
        pty.emitData("\u001b[2J\u001b[H• Working (3s • esc to interrupt)\r\n› ");
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
      }
      if ((await dispatch(detail)).exitCode !== 0) throw new Error("Captured hook failed");
    }
    const watcher = captureWatcher.mock.contexts.at(-1);
    if (!(watcher instanceof CodexTranscriptWatcher)) throw new Error("No live rollout reader");
    const append = (payload: unknown) => {
      appendFileSync(
        path,
        `${JSON.stringify({ ...completion, timestamp: new Date().toISOString(), payload })}\n`,
      );
      watcher.scan();
    };
    if ((await dispatch(survey[request]!.detail)).exitCode !== 0)
      throw new Error("Captured approval failed");
    return { session, pty, attention, append, dispatch };
  } catch (error) {
    vi.useRealTimers();
    await session.teardown();
    throw error;
  }
}
test("C-ATTN-01 Codex raises a Bash approval before its menu and coalesces the repaint", async () => {
  const { session, pty, attention } = await replay();
  try {
    expect(session.status).toBe("blocked");
    expect(attention).toEqual(["hook:codex-approval-dialog"]);
    const writes = [...pty.writes];
    const next = session.sendMessage("after the decision");
    void next.catch(() => undefined);
    pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(500);
    await session.terminal.settled();
    expect(attention).toEqual(["hook:codex-approval-dialog"]);
    expect(pty.writes).toEqual(writes);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
test("C-ATTN-02 the declined CommandExecution releases its hidden approval", async () => {
  const { session, append } = await replay();
  try {
    expect(session.status).toBe("blocked");
    const payload = completion["payload"] as Record<string, unknown>;
    append({ ...payload, thread_id: "foreign" });
    expect(session.status).toBe("blocked");
    append(payload);
    expect(session.status).toBe("running");
    const ending = survey.find((row) => row.name === "event_msg/turn_aborted")!.detail;
    append(ending["payload"]);
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
test.each([
  "allow",
  "deny",
] as const)("C-ATTN-01 caller decision %s owns the hook", async (decision) => {
  const { session, attention } = await replay(decision);
  try {
    expect(attention).toEqual([]);
    expect(session.status).toBe("running");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 disappearing approval text cannot release a hook, but a fresh turn ending can", async () => {
  const { session, pty } = await replay();
  try {
    pty.emitData(codexCommandApprovalRender);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    pty.emitData("\u001b[2J\u001b[H");
    codex.showComposer(pty);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    pty.emitData("\u001b[2J\u001b[H• Working (4s • esc to interrupt)\r\n› ");
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    expect(session.status).toBe("blocked");
    pty.emitData("\u001b[2J\u001b[H");
    codex.showComposer(pty);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a caller-blocked Stop preserves the approval until Codex accepts a Stop", async () => {
  const { session, dispatch } = await replay();
  const turn = survey[request]!.detail;
  const stop = { ...turn, hook_event_name: "Stop", stop_hook_active: false };
  try {
    const off = session.on("hook:Stop", () => ({ decision: "block", reason: "continue" }));
    await dispatch(stop);
    expect(session.status).toBe("blocked");
    off();
    await dispatch(stop);
    expect(session.status).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-ATTN-02 a foreign rollout cannot clear a live approval even with a copied receipt", async () => {
  const { session, append } = await replay(undefined, false);
  try {
    append(completion["payload"]);
    expect(session.status).toBe("blocked");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
