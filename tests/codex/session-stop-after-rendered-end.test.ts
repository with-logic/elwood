/** Late native evidence can belong to a turn already completed by its screen (C-HOOK-15). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, rolloutHeader } from "./helpers.ts";
import { ownershipHooks } from "./ownership-hooks.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idle = codexTty(codexComposer);

test.each([
  { name: "Stop alone", lateEcho: false, completeFromRollout: false },
  { name: "same-text echo and Stop", lateEcho: true, completeFromRollout: true },
])("C-HOOK-15 a screen-only predecessor's delayed $name cannot finish the next Enter", async ({
  lateEcho,
  completeFromRollout,
}) => {
  const { session, paint, writes, warnings } = await start();
  const { submit, stop } = ownershipHooks(session);
  const file = join(session.cwd, "rollout.jsonl");
  writeFileSync(file, rolloutHeader("codex-1"), { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, session.cwd, { transcript_path: file });
  const startTurn = async (turnId: string) => {
    const payload = { type: "task_started", turn_id: turnId, root_turn_id: turnId };
    appendFileSync(file, `${JSON.stringify({ type: "event_msg", payload })}\n`);
    await vi.advanceTimersByTimeAsync(250);
  };
  await paint(working);
  await paint(idle);
  expect(session.status).toBe("ready");

  const sent = session.sendPrompt("same");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  const finished = vi.fn();
  const held = session.sendMessage("held");
  void held.then(finished, finished);
  if (lateEcho) await submit("old", "same");
  await stop("old");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes()).toEqual([paste("same"), "\r"]);
  expect(finished).not.toHaveBeenCalled();
  expect(session.status).toBe("running");
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);

  if (completeFromRollout) {
    await startTurn("old");
    await stop("old");
    await vi.advanceTimersByTimeAsync(150);
    expect(finished).not.toHaveBeenCalled();
    await startTurn("current");
    await stop("current");
  } else {
    await paint(working);
    await paint(idle);
  }
  await vi.advanceTimersByTimeAsync(150);
  await held;
  expect(writes()).toEqual([paste("same"), "\r", paste("held"), "\r"]);
});
