/** Recorded Codex turn boundaries and virtual-clock session harness (PRD §7A.3, C-CODEX-31). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { start } from "./backstop-harness.ts";
import { becomeReady, dispatchStop, ptys, rolloutHeader } from "./helpers.ts";

export async function launch(initialSize = { cols: 70, rows: 40 }) {
  const { cwd, session, paint } = await start({ initialSize }, { version: "0.175.0" });
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  const attach = () => becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
  const append = (...items: readonly unknown[]) => {
    for (const item of items) appendFileSync(path, `${JSON.stringify(item)}\n`);
  };
  const poll = () => vi.advanceTimersByTimeAsync(300);
  const stopHook = (turnId: string) => dispatchStop(ptys[0]!, session, turnId);
  return { session, cwd, path, attach, append, poll, paint, stopHook };
}
