/** Delayed verified root starts must settle only their own Enter's recovery (C-API-31). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { codexTty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";

const working = codexTty(capturedFrame("codex-0.174.0/composer/working-70"));
const draftFrame = codexTty(
  capturedFrame("codex-0.174.0/composer/idle-70").replace("Ask Codex to do anything", "draft"),
);
const originalWrites = [paste("first"), "\r", paste("second"), "\r", paste("draft"), "\r"];

async function stageSuccessor() {
  const { session, paint, writes, warnings } = await start({ initialSize: { cols: 70, rows: 40 } });
  const file = join(session.cwd, "rollout.jsonl");
  writeFileSync(file, rolloutHeader("codex-1"), { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: file });
  const send = async (text: string) => {
    const sent = session.sendPrompt(text);
    await vi.advanceTimersByTimeAsync(150);
    await sent;
  };
  const rootStart = (id: string) => {
    const payload = { type: "task_started", turn_id: id, root_turn_id: id };
    appendFileSync(file, `${JSON.stringify({ type: "event_msg", payload })}\n`);
  };
  const hook = {
    session_id: "codex-1",
    turn_id: "B",
    cwd: session.cwd,
  };

  await paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  await send("first");
  await paint(working); // The frame confirms A but supplies no native ID.
  await send("second");
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    ...hook,
    hook_event_name: "UserPromptSubmit",
    prompt: "second",
    transcript_path: file,
  });
  await send("draft");
  rootStart("A");
  rootStart("B");
  const stopB = () =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      ...hook,
      hook_event_name: "Stop",
      stop_hook_active: false,
    });
  const probeRecovery = async () => {
    await paint(draftFrame);
    await vi.advanceTimersByTimeAsync(1_000);
    const draftWrites = writes();
    await vi.advanceTimersByTimeAsync(4_000);
    return {
      draftWrites,
      unconfirmed: warnings.filter(({ code }) => code === "prompt_start_unconfirmed"),
    };
  };
  return { rootStart, probeRecovery, stopB };
}

test("C-API-31 earlier rollout starts preserve the draft's recovery and warning", async () => {
  const { probeRecovery } = await stageSuccessor();
  const { draftWrites, unconfirmed } = await probeRecovery();
  expect(draftWrites).toEqual([...originalWrites, "\r"]);
  expect(unconfirmed).toHaveLength(1);
});

test("C-API-31 the draft's own start cancels retry and warning", async () => {
  const { rootStart, probeRecovery } = await stageSuccessor();
  rootStart("C");
  const { draftWrites, unconfirmed } = await probeRecovery();
  expect(draftWrites).toEqual(originalWrites);
  expect(unconfirmed).toEqual([]);
});

test("C-API-31 the draft's own start still confirms it after the preceding Stop", async () => {
  const { rootStart, probeRecovery, stopB } = await stageSuccessor();
  await stopB();
  rootStart("C");
  const { draftWrites, unconfirmed } = await probeRecovery();
  expect(draftWrites).toEqual(originalWrites);
  expect(unconfirmed).toEqual([]);
});

test("C-API-31 an older Stop cannot clear the next Enter's warning", async () => {
  const { session, paint, warnings } = await start({ initialSize: { cols: 70, rows: 40 } });
  await becomeReady(session.elwoodSessionId, session.cwd);
  await paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  await paint(`\x1b]0;⠋ codex\x07${working}`);
  expect(session.status).toBe("running");
  await paint(`\x1b]0;codex\x07${codexTty(capturedFrame("codex-0.174.0/composer/idle-70"))}`);
  expect(session.status).toBe("ready");
  const draft = session.sendPrompt("draft");
  await vi.advanceTimersByTimeAsync(150);
  await draft;
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "codex-1",
    turn_id: "older",
    cwd: session.cwd,
    stop_hook_active: false,
  });
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);
});

async function echoRecovery(predecessor: boolean) {
  const { session, paint, writes, warnings } = await start({ initialSize: { cols: 70, rows: 40 } });
  await becomeReady(session.elwoodSessionId, session.cwd);
  await paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70")));
  const send = async () => {
    const accepted = session.sendPrompt("draft");
    await vi.advanceTimersByTimeAsync(150);
    await accepted;
  };
  if (predecessor) {
    await send();
    await paint(`\x1b]0;⠋ codex\x07${working}`);
  }
  await send();
  const echo = (prompt: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-1",
      turn_id: predecessor ? "older" : "current",
      prompt,
      cwd: session.cwd,
    });
  const before = [...writes()];
  const retry = async () => {
    await paint(`\x1b]0;codex\x07${draftFrame}`);
    await vi.advanceTimersByTimeAsync(1_000);
    return writes().slice(before.length);
  };
  return { echo, retry, warnings, session };
}

test("C-API-31 a delayed same-text echo leaves the successor's retry and warning armed", async () => {
  const replay = await echoRecovery(true);
  await replay.echo("draft");
  expect(await replay.retry()).toEqual(["\r"]);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(replay.warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);
});

test.each([
  "",
  "native text differs",
])("C-API-31 an unmatched owning echo %j revokes retry", async (prompt) => {
  const replay = await echoRecovery(false);
  await replay.echo(prompt);
  expect(await replay.retry()).toEqual([]);
});

test("C-API-31 a textless predecessor hook leaves the successor's retry armed", async () => {
  const replay = await echoRecovery(true);
  await replay.echo("");
  expect(await replay.retry()).toEqual(["\r"]);
});
