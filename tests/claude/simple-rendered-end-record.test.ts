/**
 * An interrupted `ClaudeSession.send()` fires no `Stop`, so it settles from the finished screen
 * once the turn has ended: by Claude's record, or by the screen at the limit (C-TURN-02).
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { emptyComposer, workingComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { limitMs } from "../helpers/watch-ends.ts";
import { rows } from "./recorded-turn-harness.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test.each([
  "a late record",
  "no record",
])("C-TURN-02 C-API-48 an interrupted send settles with %s", async (kind) => {
  const { cwd, facade, helper } = createFacadeFixture("claude");
  const path = join(cwd, "transcript.jsonl");
  writeFileSync(path, "");
  const append = (row: unknown) => appendFileSync(path, `${JSON.stringify(row)}\n`);
  let result: Promise<unknown> | undefined;
  try {
    const live = await facade.start();
    const pty = helper.ptys[0]!;
    const hook = (hook_event_name: string, fields: Record<string, unknown>) =>
      pty.dispatchHook(live.elwoodSessionId, {
        hook_event_name,
        session_id: "claude-1",
        cwd,
        transcript_path: path,
        ...fields,
      });
    vi.useFakeTimers();
    const paint = async (frame: string) => {
      pty.emitData(frame);
      await vi.advanceTimersByTimeAsync(300);
    };
    await paint(emptyComposer("claude"));
    await hook("InstructionsLoaded", {
      file_path: "/tmp/CLAUDE.md",
      memory_type: "Project",
      load_reason: "session_start",
    });
    let settled = false;
    result = facade.send("go").finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toContain("\r");
    await hook("UserPromptSubmit", { prompt_id: "p1", prompt: "go" });
    await paint(workingComposer("claude"));
    append(rows.toolCall);
    await paint(emptyComposer("claude"));
    expect(live.status).toBe("running");
    expect(settled).toBe(false);
    if (kind === "a late record") append(rows.interrupt);
    await vi.advanceTimersByTimeAsync(kind === "a late record" ? 100 : limitMs);
    expect(live.status).toBe("ready");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(settled).toBe(true);
    expect(await result).toBe("");
  } finally {
    vi.useRealTimers();
    await facade.close();
    await result?.catch(() => undefined);
  }
});
