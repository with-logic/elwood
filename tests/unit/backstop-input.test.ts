/**
 * The backstop's release owns the screen from the release until the CLI shows work or its
 * configured composer, and a paste written then is watched from its first Enter: a hook that
 * echoes it or a Stop confirms it; with neither within 30 seconds the session warns once. A hook
 * before the Enter, a paste written outside the release, and a closed session warn about
 * nothing. The C-E2E-45 seam drops only released writes (PRD §5.3, §5.7, C-API-77). The
 * release harness runs every test on fake timers.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { PasteGuard } from "../../src/core/input/index.ts";
import type { TurnBoundaryHook } from "../../src/core/simple/turn-types.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { watchBackstopInput } from "../../src/runtime/session/backstop-input.ts";
import { setBackstopInputDroppedForTests } from "../../src/runtime/session/backstop-input-seam.ts";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { fallen, idle, screen, unarmedRelease } from "./backstop-release-harness.ts";

afterEach(() => {
  resetRuntimeSeamsForTests();
});

const prompt = (text: string): TurnBoundaryHook => ({
  hook_event_name: "UserPromptSubmit",
  prompt: text,
});
const stop: TurnBoundaryHook = { hook_event_name: "Stop" };

/** A guard over `inner` whose release ownership is `owns`, and what it reports and dispatches. */
function watched(inner: Partial<PasteGuard> = {}, owns = true) {
  const hooks = new Set<(hook: TurnBoundaryHook) => void>();
  const emitWarnings = vi.fn();
  const session = { elwoodSessionId: "s-1", closing: new AbortController(), emitWarnings };
  const guard = watchBackstopInput(
    { snapshot: () => "", staged: () => false, ...inner },
    session,
    {
      on: (_event: "hook", handler: (hook: TurnBoundaryHook) => void) => {
        hooks.add(handler);
        return () => hooks.delete(handler);
      },
    } as never,
    { agent: "codex", releaseOwnsFrame: () => owns },
  );
  const dispatch = vi.fn();
  /** Write "hello" through the guard: its paste, then its first Enter. */
  const send = async () => {
    await guard.observePaste?.("hello", undefined)?.("paste", dispatch);
    guard.beforeEnter?.();
  };
  const hook = (event: TurnBoundaryHook) => {
    for (const handler of hooks) handler(event);
  };
  return { guard, session, send, hook, hooks, dispatch, emitWarnings };
}

test("C-API-77 the release owns the screen from its release until the CLI shows work", () => {
  const gate = fallen();
  expect(gate.ownsFrame()).toBe(false);
  gate.judge(idle, false, screen);
  expect(gate.ownsFrame()).toBe(true);
  gate.judge({ ...idle, working_visible: true }, false, screen);
  expect(gate.ownsFrame()).toBe(false);
});

test("C-API-77 the release owns no screen after its configured composer, or a readiness it did not bring", () => {
  const gate = fallen();
  gate.judge(idle, false, screen);
  gate.judge(idle, false, { text: "a configured composer", cols: 80 });
  expect(gate.ownsFrame()).toBe(false);
  const readied = unarmedRelease();
  readied.readied();
  readied.judge(idle, false, screen);
  expect(readied.ownsFrame()).toBe(false);
  expect(createReadinessGate(() => {}, false).releaseOwnsFrame()).toBe(false);
});

test("C-API-77 a released paste with no confirming hook warns once, 30 seconds after its Enter", async () => {
  const { send, hook, hooks, emitWarnings } = watched();
  // A Stop before the Enter belongs to an earlier turn, and a prompt that is not the paste is
  // another submission: neither confirms it.
  hook(stop);
  await send();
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
            "Elwood sent input at the readiness backstop, but neither Codex's UserPromptSubmit hook nor a Stop confirmed it within 30 seconds, so Codex may not have received it.",
          raw: "backstop_input_unconfirmed",
        },
      ],
    ],
  ]);
  expect(hooks.size).toBe(0);
});

test.each([
  ["a prompt that echoes it", prompt("hello")],
  ["a Stop", stop],
])("C-API-77 %s after its Enter confirms a released paste", async (_, confirming) => {
  const { send, hook, hooks, emitWarnings } = watched();
  await send();
  hook(confirming);
  expect(hooks.size).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(emitWarnings).not.toHaveBeenCalled();
});

test("C-API-77 a paste the release does not own, or one in a closed session, is not watched", async () => {
  const inner = { observePaste: vi.fn(), beforeEnter: vi.fn() };
  const outside = watched(inner, false);
  await outside.send();
  expect([inner.observePaste.mock.calls, inner.beforeEnter.mock.calls]).toEqual([
    [["hello", undefined]],
    [[]],
  ]);
  const closed = watched();
  closed.session.closing.abort();
  await closed.send();
  const closing = watched();
  await closing.send();
  closing.session.closing.abort();
  expect(closing.hooks.size).toBe(0);
  vi.advanceTimersByTime(60_000);
  expect(outside.hooks.size + closed.hooks.size).toBe(0);
  for (const { emitWarnings } of [outside, closed, closing])
    expect(emitWarnings).not.toHaveBeenCalled();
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
  expect(observer).toHaveBeenCalledOnce();
  expect(observed.dispatch).not.toHaveBeenCalled();
  const outside = watched({}, false);
  expect(outside.guard.observePaste?.("hello", undefined)).toBeUndefined();
  for (const { session } of [bare, observed, outside]) session.closing.abort();
});
