/** Detached paste recovery reports the live Codex session without input content (PRD §5.7). */
import { afterEach, expect, test, vi } from "vitest";
import { ControlQueue } from "../../src/core/control-queue/index.ts";
import { pasteNudgeDelayMs, pasteSettleDelayMs } from "../../src/core/input/index.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test("C-API-31 a Codex recovery failure reports one content-free warning on the owning session", async () => {
  const { helper, cwd, facade } = createFacadeFixture("codex");
  const live = await facade.start();
  try {
    const pty = helper.ptys[0]!;
    pty.emitData(emptyComposer("codex"));
    await live.terminal.settled();
    await nativeHooks("codex", live, cwd, pty).ready();
    await live.waitForStatus((status) => status === "ready");
    const queue: unknown = Reflect.get(live, "controlQueue");
    if (!(queue instanceof ControlQueue)) throw new Error("Missing Codex control queue");
    const warnings: ElwoodWarningEvent[] = [];
    live.on("warning", (warning) => {
      warnings.push(warning);
      if (warning.code === "paste_recovery_failed") throw new Error("warning listener failed");
    });
    queue.captureMessageWriteGuard = () => (phase) => {
      if (phase === "recovery") throw new Error("private exception details");
      return true;
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const prompt = "private Codex recovery prompt";
    const sending = live.sendMessage(prompt);
    void sending.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs * 2);
    const submitted = [`\x1b[200~${prompt}\x1b[201~`, "\r"];
    expect(pty.writes).toEqual(submitted);
    await sending;
    await vi.advanceTimersByTimeAsync(pasteNudgeDelayMs * 4);
    const failures = warnings.filter(({ code }) => code === "paste_recovery_failed");
    expect(failures).toEqual([
      expect.objectContaining({ elwoodSessionId: live.elwoodSessionId, agent: "codex" }),
    ]);
    expect(JSON.stringify(failures)).not.toContain(prompt);
    expect(JSON.stringify(failures)).not.toContain("private exception details");
    expect(pty.writes).toEqual(submitted);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});
