/**
 * The backstop's release owns the screen from the release until the CLI shows work or its
 * configured composer, and a paste written then is watched from its first Enter: a hook that
 * echoes it, or a Stop before any other submission's prompt, confirms it; with neither within 30
 * seconds the session warns once. A hook before the Enter, a paste written outside the release,
 * and a closed session warn about nothing. The C-E2E-45 seam drops only released writes (PRD
 * §5.3, §5.7, C-API-77). The release harness runs every test on fake timers.
 */
import { afterEach, expect, test, vi } from "vitest";
import { markSynthesizedPrompt } from "../../src/core/simple/synthesized-prompt.ts";
import type { TurnBoundaryHook } from "../../src/core/simple/turn-types.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { prompt, stop, watched } from "./backstop-input-harness.ts";
import { fallen, idle, readyScreen, screen, unarmedRelease } from "./backstop-release-harness.ts";

afterEach(() => {
  resetRuntimeSeamsForTests();
});

test("C-API-77 the release owns the screen from its release until the CLI shows work", () => {
  const gate = fallen();
  expect(gate.ownsFrame()).toBe(false);
  gate.judge(idle, false, readyScreen);
  expect(gate.ownsFrame()).toBe(true);
  gate.judge({ ...idle, working_visible: true }, false, screen);
  expect(gate.ownsFrame()).toBe(false);
});

test("C-API-77 the release owns no screen after its configured composer, or a readiness it did not bring", () => {
  const gate = fallen();
  gate.judge(idle, false, readyScreen);
  gate.judge(idle, false, { text: "a configured composer", cols: 80 });
  expect(gate.ownsFrame()).toBe(false);
  const readied = unarmedRelease();
  readied.readied();
  readied.judge(idle, false, screen);
  expect(readied.ownsFrame()).toBe(false);
  expect(createReadinessGate(() => {}, false).releaseOwnsFrame()).toBe(false);
});

test("C-API-77 a released paste with no confirming hook warns once, 30 seconds after its Enter", async () => {
  const { paste, enter, hook, handlers, emitWarnings } = watched();
  await paste();
  // Between the paste and its Enter, a Stop belongs to an earlier turn and the echo cannot be
  // this submission's yet; after the Enter, a prompt that is not the paste is another one.
  hook(stop);
  hook(prompt("hello"));
  await enter();
  hook(prompt("something else"));
  vi.advanceTimersByTime(29_999);
  expect(emitWarnings).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(emitWarnings.mock.calls).toEqual([
    [
      [
        {
          elwoodSessionId: "s-1",
          agent: "codex",
          source: "lifecycle",
          code: "backstop_input_unconfirmed",
          severity: "warning",
          message:
            "Elwood sent input at the readiness backstop, but neither Codex's UserPromptSubmit hook nor a Stop confirmed it within 30 seconds, so Codex may not have received it. Elwood does not resend it: check the screen, and send it again if it was lost.",
          raw: "backstop_input_unconfirmed",
        } satisfies Extract<ElwoodWarningEvent, { readonly code: "backstop_input_unconfirmed" }>,
      ],
    ],
  ]);
  expect(handlers.size).toBe(0);
});

test.each([
  ["a prompt that echoes it", prompt("hello")],
  ["a Stop", stop],
] as const)("C-API-77 %s after its Enter confirms a released paste", async (_, confirming) => {
  const { send, hook, handlers, emitWarnings } = watched();
  await send();
  hook(confirming);
  expect(handlers.size).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 a synthesized prompt leaves its next Stop eligible", async () => {
  const { send, hook, handlers, emitWarnings } = watched();
  await send();
  hook(markedPrompt());
  hook(stop);
  expect(handlers.size).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

/** A prompt Elwood synthesized for a hook that carried none: no submission of its own. */
function markedPrompt(): TurnBoundaryHook {
  const event = prompt("");
  markSynthesizedPrompt(event);
  return event;
}

test("C-API-77 a Stop after another submission's prompt does not confirm a released paste", async () => {
  const { send, hook, handlers, emitWarnings } = watched();
  await send();
  hook(prompt("a later prompt"));
  hook(stop);
  expect(handlers.size).toBe(1);
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-77 a paste the release does not own, or one in a closed session, is not watched", async () => {
  const inner = { observePaste: vi.fn(), beforeEnter: vi.fn() };
  const outside = watched(inner, false);
  await outside.send();
  expect([inner.observePaste.mock.calls, inner.beforeEnter.mock.calls]).toEqual([
    [["hello", undefined, false]],
    [[]],
  ]);
  const closed = watched();
  closed.session.closing.abort();
  await closed.send();
  const closing = watched();
  await closing.send();
  closing.session.closing.abort();
  expect(closing.handlers.size).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(outside.handlers.size + closed.handlers.size).toBe(0);
  expect(outside.emitWarnings).not.toHaveBeenCalled();
  expect(closed.emitWarnings).not.toHaveBeenCalled();
  expect(closing.emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 a failing warning listener is contained", async () => {
  const { send, emitWarnings } = watched();
  emitWarnings.mockImplementation(() => {
    throw new Error("listener failed");
  });
  await send();
  expect(() => vi.advanceTimersByTime(30_000)).not.toThrow();
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-E2E-45 the seam drops only what the release sends, past the guard's own observer", async () => {
  setBackstopInputDroppedForTests(true);
  const bare = watched();
  await bare.send();
  expect(bare.dispatch).not.toHaveBeenCalled();
  const observer = vi.fn((_data: string, dispatch: () => void) => dispatch());
  const observed = watched({ observePaste: () => observer });
  await observed.send();
  expect(observer).toHaveBeenCalledTimes(2);
  expect(observed.dispatch).not.toHaveBeenCalled();
  const outside = watched({}, false);
  expect(outside.guard.observePaste?.("hello", undefined)).toBeUndefined();
  bare.session.closing.abort();
  observed.session.closing.abort();
  outside.session.closing.abort();
});

test("C-API-77 a staged paste without Enter starts no warning deadline", async () => {
  const { paste, handlers, emitWarnings } = watched();
  await paste();
  vi.advanceTimersByTime(60_000);
  expect(handlers.size).toBe(0);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 a submission between staging and Enter disqualifies its later Stop", async () => {
  const { paste, enter, hook, emitWarnings } = watched();
  await paste();
  hook(prompt("hello"));
  await enter();
  hook(stop);
  vi.advanceTimersByTime(30_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-77 overlapping watches share a listener and keep separate deadlines", async () => {
  const { send, hook, handlers, emitWarnings } = watched();
  await send("first");
  vi.advanceTimersByTime(1000);
  await send("second");
  await send("first");
  expect(handlers.size).toBe(1);
  hook(prompt("second"));
  vi.advanceTimersByTime(29_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
  // The older identical paste expired; its successor can still be confirmed by echo.
  expect(handlers.size).toBe(1);
  hook(prompt("first"));
  expect(handlers.size).toBe(0);
  vi.advanceTimersByTime(1000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});
