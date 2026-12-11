/** Start a fake Codex session and replay native hooks up to its approval decision (C-ATTN-01/02). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { CodexHookHandlers } from "../../src/codex/hooks/index.ts";
import { CodexTranscriptWatcher } from "../../src/codex/transcript/index.ts";
import { resumeCodex, startCodex } from "../../src/index.ts";
import * as codex from "../codex/helpers.ts";
import { approvalRequest, beforeApproval, completion } from "./codex-approval-survey.ts";

/** Restore the clock, spies and fake session dependencies installed by the replay. */
export function resetPermissionReplay() {
  vi.useRealTimers();
  vi.restoreAllMocks();
  codex.resetFakes();
}

/** Replay hooks up to PermissionRequest. Each append scans its payloads together.
 * Tear down the returned fake session after use. */
export async function preparePermissionReplay({
  handler,
  rolloutMatchesNativeSession = true,
  launch = "start",
}: {
  handler?: CodexHookHandlers["PermissionRequest"];
  rolloutMatchesNativeSession?: boolean;
  launch?: "start" | "resume";
} = {}) {
  codex.installFakes();
  const cwd = codex.tempDir();
  const path = join(cwd, "session.jsonl");
  writeFileSync(
    path,
    codex.rolloutHeader(
      rolloutMatchesNativeSession ? String(approvalRequest["session_id"]) : "unrelated",
    ),
  );
  const captureWatcher = vi.spyOn(CodexTranscriptWatcher.prototype, "observe");
  const options = { cwd, ...(handler && { hooks: { PermissionRequest: handler } }) };
  let session = await startCodex(options);
  if (launch === "resume") {
    await codex.becomeReady(session.elwoodSessionId, cwd, {
      session_id: String(approvalRequest["session_id"]),
      transcript_path: path,
    });
    await session.stop();
    session = await resumeCodex({ ...options, elwoodSessionId: session.elwoodSessionId });
  }
  const pty = codex.ptys.at(-1)!;
  const attention: string[] = [];
  session.on("activity", (event) => {
    if (event.kind === "attention") attention.push(`${event.source}:${event.label}`);
  });
  vi.useFakeTimers();
  const dispatch = async (detail: Record<string, unknown>) => {
    const reply = await pty.dispatchHook(session.elwoodSessionId, {
      ...detail,
      cwd,
      transcript_path: path,
    });
    if (reply.exitCode !== 0) throw new Error(`Captured hook failed: ${detail["hook_event_name"]}`);
    return reply;
  };
  try {
    for (const { name, detail } of beforeApproval) {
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
      await dispatch(detail);
    }
    const watcher = captureWatcher.mock.contexts.at(-1);
    if (!(watcher instanceof CodexTranscriptWatcher)) throw new Error("No live rollout reader");
    const append = (...payloads: unknown[]) => {
      const timestamp = new Date().toISOString();
      const rows = payloads.map((payload) => JSON.stringify({ ...completion, timestamp, payload }));
      appendFileSync(path, `${rows.join("\n")}\n`);
      watcher.scan();
    };
    return { session, pty, attention, append, dispatch };
  } catch (error) {
    vi.useRealTimers();
    await session.teardown();
    throw error;
  }
}
