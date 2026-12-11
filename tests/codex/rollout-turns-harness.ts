/** Recorded Codex turn boundaries and virtual-clock session harness (PRD §7A.3, C-CODEX-31). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { CodexHookEventFor } from "../../src/codex/hooks/index.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";

export async function launch() {
  const { cwd, session, paint } = await start(
    { initialSize: { cols: 70, rows: 40 } },
    { version: "0.175.0" },
  );
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  const attach = () => becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
  const append = (...items: readonly unknown[]) => {
    for (const item of items) appendFileSync(path, `${JSON.stringify(item)}\n`);
  };
  const poll = () => vi.advanceTimersByTimeAsync(300);
  const stopHook = (turnId: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "Stop",
      session_id: "codex-1",
      turn_id: turnId,
      stop_hook_active: false,
      cwd,
    } satisfies CodexHookEventFor<"Stop">);
  return { session, cwd, path, attach, append, poll, paint, stopHook };
}
