/**
 * An interrupted `CodexSession.send()` fires no `Stop`, so it settles from the finished screen
 * once the turn has ended: by the rollout's record, or by the screen at the limit (C-TURN-02).
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { codexIdle } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks } from "../fixtures/owned-turn/session.ts";
import { becomeReady, ptys, resetFakes, rolloutHeader } from "./helpers.ts";
import { limitMs, working } from "./recorded-turn-harness.ts";
import { recordedSuccessor } from "./rollout-successor-fixture.ts";
import { watchSettlement } from "./workspace-trust-answer-helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const clear = "\u001b[2J\u001b[H";

test.each([
  "a late record",
  "no record",
])("C-TURN-02 C-API-48 an interrupted send settles with %s", async (kind) => {
  const { cwd, facade } = createFacadeFixture("codex", { initialSize: { cols: 100, rows: 40 } });
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  const append = (record: unknown) => appendFileSync(path, `${JSON.stringify(record)}\n`);
  let result: Promise<unknown> | undefined;
  try {
    const live = await facade.start();
    vi.useFakeTimers();
    await becomeReady(live.elwoodSessionId, cwd, { transcript_path: path });
    const pty = ptys[0]!;
    const paint = async (frame: string) => {
      pty.emitData(`${clear}${frame}`);
      await vi.advanceTimersByTimeAsync(300);
    };
    await paint(codexIdle);
    result = facade.send("go");
    const send = watchSettlement(result);
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toContain("\r");
    const { start, end } = recordedSuccessor("owned");
    append(start);
    await nativeHooks("codex", live, cwd, pty).submit("owned", "go");
    await vi.advanceTimersByTimeAsync(300); // The rollout's start is read before Codex repaints.
    await paint(working);
    await paint(codexIdle);
    expect(live.status).toBe("running");
    if (kind === "a late record") append(end);
    await vi.advanceTimersByTimeAsync(kind === "a late record" ? 300 : limitMs);
    expect(live.status).toBe("ready");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(send.settled).toBe(true);
    expect(await result).toBe("");
  } finally {
    vi.useRealTimers();
    await facade.close();
    await result?.catch(() => undefined);
  }
});
