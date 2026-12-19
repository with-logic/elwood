/** Replay the recorded Codex approval hooks on a fake PTY (C-ATTN-01/02). */
import { vi } from "vitest";
import type { CodexHookHandlers } from "../../src/codex/hooks/index.ts";
import type { CodexSessionApi } from "../../src/codex/session/types.ts";
import { startCodex } from "../../src/index.ts";
import { codexLegacyDraft, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { codexSmallComposer } from "../fixtures/trust-composer.ts";
import { approvalRequest, beforeApproval } from "../helpers/codex-approval-survey.ts";
import { installFakes, ptys, showComposer, tempDir } from "./helpers.ts";

export async function permissionHookReplay(
  handler?: CodexHookHandlers["PermissionRequest"],
  pathFields: Readonly<{ transcript_path?: unknown }> = {},
  beforeHooks?: (session: CodexSessionApi) => void,
) {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({
    cwd,
    ...(handler && { hooks: { PermissionRequest: handler } }),
  });
  const pty = ptys.at(-1)!;
  vi.useFakeTimers();
  const { transcript_path: _path, ...request } = approvalRequest;
  function dispatch(detail: Record<string, unknown>, fields = pathFields) {
    const { transcript_path: _recordedPath, ...hook } = detail;
    return pty.dispatchHook(session.elwoodSessionId, { ...hook, ...fields, cwd });
  }
  try {
    beforeHooks?.(session);
    for (const { name, detail } of beforeApproval) {
      if (name === "UserPromptSubmit") {
        showComposer(pty);
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
        const send = session.sendPrompt(String(detail["prompt"]));
        await vi.advanceTimersByTimeAsync(500);
        await send;
        pty.emitData(workingComposer("codex"));
        await vi.advanceTimersByTimeAsync(10);
        await session.terminal.settled();
      }
      if ((await dispatch(detail)).exitCode !== 0) throw new Error(`Captured ${name} hook failed`);
    }
    return {
      session,
      pty,
      paintDraft: (text: string) =>
        pty.emitData(
          codexLegacyDraft(`• Working (3s • esc to interrupt)\n${codexSmallComposer}`, text),
        ),
      dispatch,
      request,
      stop: {
        hook_event_name: "Stop",
        session_id: request["session_id"],
        turn_id: request["turn_id"],
        stop_hook_active: false,
      },
    };
  } catch (error) {
    vi.useRealTimers();
    try {
      await session.teardown();
    } catch (teardownError) {
      throw new AggregateError([error, teardownError], "Permission replay and teardown failed");
    }
    throw error;
  }
}
