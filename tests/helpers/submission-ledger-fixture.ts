/** Cross-adapter physical submission ledger replay hooks (C-HOOK-11/15). */
import assert from "node:assert/strict";
import type { ClaudeHookEvent, ClaudeHookEventFor } from "../../src/claude/hooks/events.ts";
import { ClaudeSessionImpl } from "../../src/claude/session/instance.ts";
import type { CodexHookEvent, CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { startClaude, startCodex } from "../../src/index.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";

export async function submissionLedgerFixture(agent: "claude" | "codex") {
  const helper = agent === "claude" ? claude : codex;
  helper.installFakes();
  const cwd = helper.tempDir();
  const session = await (agent === "claude" ? startClaude : startCodex)({ cwd });
  assert(session instanceof ClaudeSessionImpl || session instanceof CodexSessionImpl);
  const pty = helper.ptys[0]!;
  const fields = { session_id: `${agent}-1`, cwd };
  const dispatch = (event: ClaudeHookEvent | CodexHookEvent) =>
    pty.dispatchHook(session.elwoodSessionId, event);
  const start = () => {
    const event = {
      ...fields,
      hook_event_name: "SessionStart",
      source: "startup",
    } satisfies ClaudeHookEventFor<"SessionStart"> & CodexHookEventFor<"SessionStart">;
    return dispatch(event);
  };
  const stop = (id: string) => {
    const event = { ...fields, hook_event_name: "Stop", stop_hook_active: false } as const;
    return dispatch(
      agent === "claude"
        ? ({ ...event, prompt_id: id } satisfies ClaudeHookEventFor<"Stop">)
        : ({ ...event, turn_id: id } satisfies CodexHookEventFor<"Stop">),
    );
  };
  const echo = (prompt: string, id: string) => {
    const event = { ...fields, hook_event_name: "UserPromptSubmit", prompt } as const;
    return dispatch(
      agent === "claude"
        ? ({ ...event, prompt_id: id } satisfies ClaudeHookEventFor<"UserPromptSubmit">)
        : ({ ...event, turn_id: id } satisfies CodexHookEventFor<"UserPromptSubmit">),
    );
  };
  return { helper, session, pty, start, stop, echo };
}
