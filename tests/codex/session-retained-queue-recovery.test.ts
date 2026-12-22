/** Recover a staged draft after its original queue clearance deadline (C-API-73). */
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { paste } from "./backstop-harness.ts";
import { dispatchStop, ptys } from "./helpers.ts";
import { appendRecord } from "./turn-commit-harness.ts";
import {
  composer as idle,
  startWorkingSession,
  capturedComposer as working,
} from "./working-composer-fixture.ts";

const retained = "Retained handoff";
async function fixture(attachRollout = false) {
  const h = await startWorkingSession("0.179.0", attachRollout);
  const queued = async (text: string, pending?: readonly string[]) => {
    const { session, paint } = h;
    const send = session.sendPrompt(text, { inputTarget: "unchecked" });
    void send.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(1);
    await paint(working({ draft: text, ...(pending ? { pending } : {}) }));
    await vi.advanceTimersByTimeAsync(149);
    return { send };
  };
  const complete = (turnId: string) => dispatchStop(ptys[0]!, h.session, turnId);
  const { session } = h;
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected Codex session");
  const start = (turnId: string) =>
    session.observeVerifiedBoundary({
      phase: "start",
      type: "task_started",
      turnId,
    });
  return { ...h, queued, complete, start };
}

const submittedTimeout = { code: "wait_timeout", details: { dispatchStage: "submitted" } };

test.each([
  "before",
  "after",
])("C-API-73 a Tab draft survives older native turns starting %s its deadline", async (when) => {
  const { session, cwd, rollout, paint, writes, queued, complete, start } = await fixture(true);
  const older = ["First queued prompt", "Second queued prompt"];
  const before = [...older, retained].flatMap((text) => [paste(text), "\t"]);
  await paint(working());
  for (let i = 0; i < older.length; i++) {
    const send = await queued(older[i]!, older.slice(0, i));
    await paint(working({ pending: older.slice(0, i + 1) }));
    await send.send;
  }
  const parked = await queued(retained, older);
  const timeout = expect(parked.send).rejects.toMatchObject(submittedTimeout);
  void timeout.catch(() => undefined);
  const expire = async () => {
    await vi.advanceTimersByTimeAsync(16_250);
    await timeout;
  };
  if (when === "after") await expire();
  await complete("anchor-turn");
  for (let i = 0; i < older.length; i++) {
    const turnId = `older-${i}`;
    start(turnId);
    const hook = {
      cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit" as const,
      prompt: older[i]!,
      turn_id: turnId,
    };
    await ptys[0]!.dispatchHook(session.elwoodSessionId, hook);
    await ptys[0]!.dispatchHook(session.elwoodSessionId, hook);
    // The previous Stop can return before its independently watched rollout ends.
    const predecessor = i === 0 ? "anchor-turn" : "older-0";
    appendRecord(rollout, "task_complete", predecessor);
    await vi.advanceTimersByTimeAsync(250);
    start(predecessor);
    await complete(predecessor);
    await paint(working({ draft: retained, pending: older.slice(i + 1) }));
    if (i === 0 && when === "before") await expire();
    await complete(turnId);
  }
  expect(writes()).toEqual(before);
  await paint(idle({ working: false, draft: retained }));
  await vi.advanceTimersByTimeAsync(700);
  expect(writes()).toEqual([...before, "\r"]);

  const next = session.sendPrompt("Successor", { inputTarget: "unchecked" });
  await vi.advanceTimersByTimeAsync(300);
  expect(writes()).toEqual([...before, "\r"]);
  await paint(idle({ working: false }));
  await vi.advanceTimersByTimeAsync(200);
  await next;
  expect(writes()).toEqual([...before, "\r", paste("Successor"), "\r"]);
});

test.each([
  "caller input",
  "native echo",
  "new panel item",
  "unknown turn",
  "multiple unknown turns",
])("C-API-73 late recovery leaves a timed-out draft alone after %s", async (change) => {
  const { session, cwd, paint, writes, queued, complete, start } = await fixture();
  await paint(working());
  const timeout = expect((await queued(retained)).send).rejects.toMatchObject(submittedTimeout);
  void timeout.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(16_250);
  await timeout;
  const before = [paste(retained), "\t"];
  if (change === "caller input") {
    await session.sendKeys("x");
    before.push("x");
  } else if (change === "native echo") {
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: "codex-1",
      hook_event_name: "UserPromptSubmit",
      prompt: retained,
      turn_id: "anchor-turn",
    });
  } else if (change === "new panel item") {
    await paint(working({ draft: retained, pending: retained }));
  }
  await complete("anchor-turn");
  if (change === "unknown turn" || change === "multiple unknown turns") start("unknown-turn");
  if (change === "multiple unknown turns") start("other-turn");
  await paint(idle({ working: false, draft: retained }));
  await vi.advanceTimersByTimeAsync(700);
  expect(writes()).toEqual(before);
});

test("C-API-73 withhold Enter after an identical panel item reappears", async () => {
  const { paint, writes, queued, complete } = await fixture();
  await paint(working());
  const older = await queued(retained);
  await paint(working({ pending: [retained] }));
  await older.send;
  const newDraft = await queued(retained, [retained]);
  const timeout = expect(newDraft.send).rejects.toMatchObject(submittedTimeout);
  void timeout.catch(() => undefined);
  const keys = [paste(retained), "\t", paste(retained), "\t"];
  expect(writes()).toEqual(keys);
  // The old list occurrence drains, then the same full pending item reappears.
  await paint(working({ draft: retained }));
  await paint(working({ draft: retained, pending: [retained] }));
  await paint(working({ draft: retained }));
  await vi.advanceTimersByTimeAsync(16_250);
  await timeout;
  await complete("anchor-turn");
  await paint(idle({ working: false, draft: retained }));
  await vi.advanceTimersByTimeAsync(700);
  expect(writes()).toEqual(keys);
});

test("C-API-73 do not recover twice across the original deadline", async () => {
  const { paint, writes, queued, complete } = await fixture();
  await paint(working());
  const draft = await queued(retained);
  const timeout = expect(draft.send).rejects.toMatchObject(submittedTimeout);
  void timeout.catch(() => undefined);
  await complete("anchor-turn");
  await paint(idle({ working: false, draft: retained }));
  await vi.advanceTimersByTimeAsync(5_100);
  const keys = [paste(retained), "\t", "\r"];
  expect(writes()).toEqual(keys);
  await vi.advanceTimersByTimeAsync(11_150);
  await timeout;
  await paint(idle({ working: false, draft: retained }));
  await vi.advanceTimersByTimeAsync(700);
  expect(writes()).toEqual(keys);
});
