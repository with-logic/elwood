/** Raw Codex submission starts cannot confirm a later queued Enter (C-API-31). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";

async function rawPredecessor() {
  const { session, paint, writes, warnings } = await start();
  const file = join(session.cwd, "rollout.jsonl");
  writeFileSync(file, rolloutHeader("codex-1"), { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: file });
  const echo = (turnId: string, prompt: string) =>
    ptys[0]!.dispatchHook(session.elwoodSessionId, {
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

  await session.sendKeys("raw\r");
  await echo("A", "raw");
  await send("second");
  await echo("B", "second");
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
  const { beforeRecovery, probeRecovery } = await rawPredecessor();
  const { afterRecovery, unconfirmed } = await probeRecovery();
  expect(beforeRecovery.slice(-4)).toEqual([paste("second"), "\r", paste("draft"), "\r"]);
  expect(afterRecovery).toEqual([...beforeRecovery, "\r"]);
  expect(unconfirmed).toHaveLength(1);
});

test("C-API-31 the draft's own start still cancels recovery and warning", async () => {
  const { beforeRecovery, rootStart, probeRecovery } = await rawPredecessor();
  rootStart("C");
  const { afterRecovery, unconfirmed } = await probeRecovery();
  expect(afterRecovery).toEqual(beforeRecovery);
  expect(unconfirmed).toEqual([]);
});
