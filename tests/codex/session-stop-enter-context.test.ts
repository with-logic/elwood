/** The first physical Enter can carry its live originating Stop's authority (C-HOOK-15). */
import assert from "node:assert/strict";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { withStopInput } from "../../src/core/stop-input.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test.each([
  {
    reason: "current",
    settleCallback: false,
    supersedeTurn: false,
    supersedeEnter: false,
    ownsEnter: true,
  },
  {
    reason: "callback returned",
    settleCallback: true,
    supersedeTurn: false,
    supersedeEnter: false,
    ownsEnter: undefined,
  },
  {
    reason: "turn changed",
    settleCallback: false,
    supersedeTurn: true,
    supersedeEnter: false,
    ownsEnter: undefined,
  },
  {
    reason: "Enter generation changed",
    settleCallback: false,
    supersedeTurn: false,
    supersedeEnter: true,
    ownsEnter: undefined,
  },
])("C-HOOK-15 carries Stop authority at physical Enter with $reason", async ({
  settleCallback,
  supersedeTurn,
  supersedeEnter,
  ownsEnter,
}) => {
  const { session, writes } = await start();
  assert(session instanceof CodexSessionImpl);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const observe = vi.spyOn(session.inputConfirmation, "observePaste");
  const finish = Promise.withResolvers<void>();
  let submitted: Promise<void> | undefined;
  let turnCurrent = true;
  const dispatch = withStopInput(
    { hookName: "Stop", session, ownsPromptStop: () => turnCurrent },
    async () => {
      submitted = session.sendPrompt("next");
      await finish.promise;
    },
  );
  // Let the bracketed paste reach the PTY before the normal settle timer fires.
  await vi.advanceTimersByTimeAsync(0);
  expect(writes()).toEqual([paste("next")]);
  if (supersedeTurn) turnCurrent = false;
  if (supersedeEnter) session.stopCompletion.submitted();
  if (settleCallback) {
    finish.resolve();
    await dispatch;
  }
  await vi.advanceTimersByTimeAsync(150);
  assert(submitted);
  await submitted;
  finish.resolve();
  await dispatch;
  expect(writes()).toEqual([paste("next"), "\r"]);
  expect(observe).toHaveBeenCalledOnce();
  expect(observe.mock.calls[0]?.[3]?.enteredFromOwningStop).toBe(ownsEnter);
});
