/** Codex warns once when it cannot confirm a submitted prompt (C-API-31). */
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys } from "./helpers.ts";

test("C-API-31 five seconds after the physical Enter, a warning for a lost prompt leaves the next message queued", async () => {
  const { session, warnings, writes, paint } = await start();
  await paint(codexTty(codexSmallComposer));
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendMessage("lost-draft");
  const next = session.sendMessage("next-message");
  const settled = vi.fn<() => void>();
  void next.then(settled, settled);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  expect(writes()).toEqual([paste("lost-draft"), "\r"]);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings.map((warning) => warning.code)).not.toContain("prompt_start_unconfirmed");
  await vi.advanceTimersByTimeAsync(1);
  const warning = warnings.find(({ code }) => code === "prompt_start_unconfirmed");
  expect(warning).toMatchObject({
    elwoodSessionId: session.elwoodSessionId,
    agent: "codex",
    source: "lifecycle",
    code: "prompt_start_unconfirmed",
    raw: "prompt_start_unconfirmed",
    severity: "warning",
    message:
      "Elwood could not confirm whether Codex accepted the prompt within 5 seconds of Enter. Check the composer before sending the prompt again.",
  });
  expect(JSON.stringify(warning)).not.toMatch(/lost-draft|next-message/);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warnings.filter((warning) => warning.code === "prompt_start_unconfirmed")).toHaveLength(1);
  expect(settled).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(2);
  expect(session.status).toBe("running");
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "codex-1",
    turn_id: "first-turn",
    cwd: session.cwd,
    stop_hook_active: false,
  });
  await vi.advanceTimersByTimeAsync(150);
  expect(writes()).toEqual([paste("lost-draft"), "\r", paste("next-message"), "\r"]);
  await expect(next).resolves.toBeUndefined();
});

test("C-API-31 a fresh working frame confirms Enter when rollout records are unavailable", async () => {
  const { session, warnings, paint } = await start();
  await paint(codexTty(codexSmallComposer));
  await becomeReady(session.elwoodSessionId, session.cwd);
  const sent = session.sendPrompt("work");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rendered_turn_started" }),
  );
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.map(({ code }) => code)).not.toContain("prompt_start_unconfirmed");
  await paint(codexTty(codexSmallComposer));
  const missed = session.sendPrompt("no fresh work");
  await vi.advanceTimersByTimeAsync(150);
  await missed;
  await vi.advanceTimersByTimeAsync(5_000);
  expect(warnings.filter(({ code }) => code === "prompt_start_unconfirmed")).toHaveLength(1);
});
