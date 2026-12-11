/** One ergonomic Codex send shares its normalized paste with confirmation (PRD §5.7/§5.8). */
import { afterEach, expect, test, vi } from "vitest";
import { acceptanceSignalForSession } from "../../src/core/simple/acceptance-signal.ts";
import { emptyComposer } from "../fixtures/owned-turn/composer.ts";
import { createFacadeFixture } from "../fixtures/owned-turn/session.ts";
import { becomeReady, ptys, resetFakes } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  resetFakes();
});

test("C-API-48 the facade normalizes its physical paste once and still warns on a missed Enter", async () => {
  const { cwd, facade } = createFacadeFixture("codex");
  let result: Promise<unknown> | undefined;
  try {
    const live = await facade.start();
    await becomeReady(live.elwoodSessionId, cwd);
    const acceptance = acceptanceSignalForSession(live);
    const normalize = vi.spyOn(acceptance, "pastedText");
    const fallback = vi.spyOn(acceptance, "pastedDigest");
    const warnings: string[] = [];
    live.on("warning", ({ code }) => {
      warnings.push(code);
    });
    vi.useFakeTimers();
    ptys[0]!.emitData(emptyComposer("codex"));
    result = facade.send("  one\r\ntwo ", { timeoutMs: 6_000 }).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(5_500);
    expect(ptys[0]!.writes).toContain("\r");
    expect(warnings).toContain("prompt_start_unconfirmed");
    expect(normalize).toHaveBeenCalledExactlyOnceWith("  one\r\ntwo ");
    expect(fallback).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    await facade.close();
    await result;
  }
});
