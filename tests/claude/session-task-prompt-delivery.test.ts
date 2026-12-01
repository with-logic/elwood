/** Deferred native prompt delivery honors hook and terminal boundaries (C-API-20, C-API-74). */
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, expect, test } from "vitest";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import { assertStopInput } from "../../src/core/stop-input.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { nativeUser, tmpFile, writeRecords } from "../unit/claude-transcript-helpers.ts";

const text = "<task-notification>authored by Claude</task-notification>";
const turnId = "task-native";
afterEach(resetAdapters);

async function taskSession() {
  const file = tmpFile();
  writeRecords(file);
  const { facade, cwd, helper } = createFacadeFixture("claude");
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const hooks = nativeHooks("claude", live, cwd, pty);
  const submit = () =>
    hooks.hook({
      hook_event_name: "UserPromptSubmit",
      prompt_id: turnId,
      transcript_path: file,
      prompt: text,
    });
  const commitAndScan = () => {
    writeRecords(file, {
      ...nativeUser(turnId, text),
      promptSource: "system",
      origin: { kind: "task-notification" },
    });
    return hooks.hook({
      hook_event_name: "Stop",
      prompt_id: turnId,
      transcript_path: file,
      stop_hook_active: false,
      last_assistant_message: "",
    });
  };
  return { facade, live, pty, submit, commitAndScan };
}

test("C-HOOK-04 a delayed prompt listener does not inherit the Stop that scans it", async () => {
  const { facade, live, submit, commitAndScan } = await taskSession();
  const resume = Promise.withResolvers<void>();
  const result = Promise.withResolvers<void>();
  live.on("activity", (event) => {
    if (event.kind !== "user_message") return;
    void resume.promise.then(() => assertStopInput(live)).then(result.resolve, result.reject);
  });
  try {
    await submit();
    await commitAndScan();
    resume.resolve();
    await expect(result.promise).resolves.toBeUndefined();
  } finally {
    resume.resolve();
    await facade.teardown();
  }
});

test("C-API-20 a rejecting deferred prompt listener never reports after terminal exit", async () => {
  const { facade, live, pty, submit } = await taskSession();
  const order: string[] = [];
  const exited = Promise.withResolvers<void>();
  live.on("activity", (event) => {
    if (event.kind !== "user_message") return;
    order.push("prompt");
    return Promise.reject(new Error("observer failed during final flush"));
  });
  live.on("warning", ({ code }) => {
    if (code === "hook_observer_failed") order.push("warning");
  });
  live.on("terminal:exit", () => {
    order.push("exit");
    exited.resolve();
  });
  try {
    await submit();
    pty.emitExit({ exitCode: 0 });
    await exited.promise;
    await nextTurn();
    expect(order).toEqual(["prompt", "exit"]);
  } finally {
    await facade.teardown();
  }
});

test("C-API-74 a real hook block emits the ordinary message even with early matching evidence", async () => {
  const { facade, live, submit, commitAndScan } = await taskSession();
  const entered = Promise.withResolvers<void>();
  const respond = Promise.withResolvers<{ decision: "block"; reason: string }>();
  const messages: ElwoodActivityEvent[] = [];
  live.on("activity", (event) => {
    if (event.kind === "user_message") messages.push(event);
  });
  live.on("hook:UserPromptSubmit", () => {
    entered.resolve();
    return respond.promise;
  });
  const result = submit();
  try {
    await entered.promise;
    await commitAndScan();
    expect(messages).toEqual([]);
    respond.resolve({ decision: "block", reason: "fixture block" });
    expect(JSON.parse((await result).stdout)).toEqual({
      decision: "block",
      reason: "fixture block",
    });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ kind: "user_message", text, turnId });
    expect(messages[0]?.promptProvenance).toBeUndefined();
  } finally {
    respond.resolve({ decision: "block", reason: "fixture block" });
    await result.catch(() => undefined);
    await facade.teardown();
  }
});
