/** The first physical Enter can carry its live originating Stop's authority (C-HOOK-15). */
import assert from "node:assert/strict";
import { expect, onTestFinished, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { withSubmissionAttempt } from "../../src/core/simple/submission-context.ts";
import { withStopInput } from "../../src/core/stop-input.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

async function stagedEnter() {
  const { session, writes } = await start();
  assert(session instanceof CodexSessionImpl);
  await becomeReady(session.elwoodSessionId, session.cwd);
  const observe = vi.spyOn(session.inputConfirmation, "observePaste");
  const finish = Promise.withResolvers<void>();
  let submitted: Promise<void> | undefined;
  let turnCurrent = true;
  const dispatch = withStopInput(
    { hookName: "Stop", session, isCapturedStopTurnCurrent: () => turnCurrent },
    async () => {
      submitted = withSubmissionAttempt(
        session,
        {
          beforeEnter: (_payload, prepared) => {
            assert(prepared);
            prepared.normalizedPromptDigest = "before-enter-was-called";
          },
        },
        () => session.sendPrompt("next"),
      );
      void submitted.catch(() => {});
      await finish.promise;
    },
  );
  const finishCallback = () => {
    finish.resolve();
    return dispatch;
  };
  onTestFinished(finishCallback);
  await vi.advanceTimersByTimeAsync(0);
  const stagedWrites = writes();
  const enter = async () => {
    await vi.advanceTimersByTimeAsync(150);
    assert(submitted);
    await submitted;
    await finishCallback();
    return observe.mock.calls[0]?.[3];
  };
  return {
    session,
    enter,
    writes,
    stagedWrites,
    finishCallback,
    changeTurn: () => {
      turnCurrent = false;
    },
  };
}

test("C-HOOK-15 the first Enter carries its current Stop's authority", async () => {
  const { enter, writes, stagedWrites } = await stagedEnter();
  expect(stagedWrites).toEqual([paste("next")]);
  expect(await enter()).toMatchObject({
    normalizedPromptDigest: "before-enter-was-called",
    enteredFromOwningStop: true,
  });
  expect(writes()).toEqual([paste("next"), "\r"]);
});

test("C-HOOK-15 the first Enter loses authority when its callback returns", async () => {
  const { finishCallback, enter } = await stagedEnter();
  await finishCallback();
  expect((await enter())?.enteredFromOwningStop).toBeUndefined();
});

test("C-HOOK-15 a different native owner invalidates authority before Enter", async () => {
  const { changeTurn, enter } = await stagedEnter();
  changeTurn();
  expect((await enter())?.enteredFromOwningStop).toBeUndefined();
});

test("C-HOOK-15 a changed physical generation invalidates authority before Enter", async () => {
  const { session, enter } = await stagedEnter();
  session.stopCompletion.submitted();
  expect((await enter())?.enteredFromOwningStop).toBeUndefined();
});
