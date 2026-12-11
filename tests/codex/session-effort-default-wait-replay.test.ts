/** C-E2E-37: Codex’s recorded default footer remains unchanged until the launch effort deadline. */
import { afterEach, expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { CodexSession, type ElwoodWarningEvent } from "../../src/index.ts";
import { effortDefault, initialSize, paint } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
});

test("C-E2E-37 the public default wait reaches ready by 50 seconds on an unconfigured Codex footer", async () => {
  installFakes({ version: "0.172.0" });
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const session = new CodexSession({
    cwd: tempDir(),
    initialSize,
    model: "gpt-6-luna",
    reasoningEffort: "low",
  });
  const launched = Date.now();
  const live = await session.start();
  try {
    const warnings: ElwoodWarningEvent[] = [];
    live.on("warning", (event) => warnings.push(event));
    const hostStarted = Date.now();
    const waited = live.waitForStatus((state) => state === "ready");
    void waited.catch(() => undefined);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(20_000);
    ptys[0]!.emitData(paint(effortDefault));
    await vi.advanceTimersByTimeAsync(Math.max(0, launched + 49_000 - Date.now()));
    expect(live.terminal.snapshot().text).toMatch(/GPT-6-Luna default/);
    expect(live.status).not.toBe("ready");
    expect(warnings).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(live.status).toBe("ready");
    expect(await waited).toBe("ready");
    expect(Date.now() - launched).toBeLessThan(53_000);
    expect(Date.now() - hostStarted).toBeLessThan(55_000);
    expect(live.terminal.snapshot().text).toMatch(/GPT-6-Luna default/);
    expect(warnings.map(({ code }) => code)).toEqual(["codex_effort_unconfirmed"]);
  } finally {
    vi.useRealTimers();
    await session.close();
  }
});
