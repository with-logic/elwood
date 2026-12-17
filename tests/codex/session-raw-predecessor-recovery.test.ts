/** Raw Codex submission starts cannot confirm a later queued Enter (C-API-31). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { resumeCodex } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";

async function openWithRollout() {
  const fixture = await start();
  const { session } = fixture;
  const file = join(session.cwd, "rollout.jsonl");
  writeFileSync(file, rolloutHeader("codex-1"), { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: file });
  return { ...fixture, file };
}

type Scenario = Pick<
  Awaited<ReturnType<typeof openWithRollout>>,
  "session" | "file" | "paint" | "writes" | "warnings"
>;

async function rawPredecessor(
  { session, file, paint, writes, warnings }: Scenario,
  whilePending = false,
) {
  const echo = (turnId: string, prompt: string) =>
    ptys.at(-1)!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-1",
      turn_id: turnId,
      prompt,
      cwd: session.cwd,
      transcript_path: file,
    });
  const send = async (prompt: string) => {
    const sent = session.sendPrompt(prompt);
    await vi.advanceTimersByTimeAsync(150);
    await sent;
  };
  const rootStart = (id: string) => {
    const payload = { type: "task_started", turn_id: id, root_turn_id: id };
    appendFileSync(file, `${JSON.stringify({ type: "event_msg", payload })}\n`);
  };

  if (whilePending) await send("second");
  await session.sendKeys("raw\r");
  await echo("A", "raw");
  if (!whilePending) await send("second");
  await echo("B", "second");
  // Raw input or resume made this explicit send untrackable. A fresh empty composer
  // after its confirmation deadline lets the next draft reach the PTY.
  await paint(codexTty(codexSmallComposer));
  await vi.advanceTimersByTimeAsync(5_000);
  await send("draft");
  const beforeRecovery = [...writes()];
  rootStart("A");
  rootStart("B");
  const probeRecovery = async () => {
    await paint(codexTty(codexSmallComposer.replace("Ask Codex to do anything", "draft")));
    await vi.advanceTimersByTimeAsync(1_000);
    const afterRecovery = [...writes()];
    await vi.advanceTimersByTimeAsync(4_000);
    return {
      afterRecovery,
      unconfirmed: warnings.filter(({ code }) => code === "prompt_start_unconfirmed"),
    };
  };
  return { beforeRecovery, rootStart, probeRecovery };
}

test("C-API-31 delayed raw start leaves the draft's recovery and warning active", async () => {
  const { beforeRecovery, probeRecovery } = await rawPredecessor(await openWithRollout());
  const { afterRecovery, unconfirmed } = await probeRecovery();
  expect(beforeRecovery.slice(-4)).toEqual([paste("second"), "\r", paste("draft"), "\r"]);
  expect(afterRecovery).toEqual([...beforeRecovery, "\r"]);
  expect(unconfirmed).toHaveLength(1);
});

test("C-API-31 the draft's own start still cancels recovery and warning", async () => {
  const { beforeRecovery, rootStart, probeRecovery } = await rawPredecessor(
    await openWithRollout(),
  );
  rootStart("C");
  const { afterRecovery, unconfirmed } = await probeRecovery();
  expect(afterRecovery).toEqual(beforeRecovery);
  expect(unconfirmed).toEqual([]);
});

test("C-API-31 a resumed session leaves recovery active after a mismatched raw echo", async () => {
  const { session: original, file } = await openWithRollout();
  // Replay an already committed turn from the saved session before any new raw input.
  appendFileSync(
    file,
    `${JSON.stringify({
      type: "event_msg",
      payload: {
        type: "task_started",
        turn_id: "saved",
        root_turn_id: "saved",
      },
    })}\n`,
  );
  await vi.advanceTimersByTimeAsync(250);
  vi.useRealTimers();
  await original.stop();
  const session = await resumeCodex({
    cwd: original.cwd,
    elwoodSessionId: original.elwoodSessionId,
  });
  try {
    const fixture = await observeBackstopSession(session, () => ptys.at(-1)!);
    await ptys.at(-1)!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "SessionStart",
      session_id: "codex-1",
      cwd: session.cwd,
      model: "gpt-5.3-codex",
      source: "resume",
      transcript_path: file,
    });
    await fixture.paint(codexTty(codexSmallComposer));
    const { beforeRecovery, probeRecovery } = await rawPredecessor(
      { session, file, ...fixture },
      true,
    );
    const { afterRecovery, unconfirmed } = await probeRecovery();
    expect(beforeRecovery).toEqual([paste("second"), "\r", "raw\r", paste("draft"), "\r"]);
    expect(afterRecovery).toEqual([...beforeRecovery, "\r"]);
    expect(unconfirmed).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
