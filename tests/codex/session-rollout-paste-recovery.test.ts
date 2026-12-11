/** A live Codex rollout revokes recovery Enter for a paste that started a turn (PRD §5.3, C-CODEX-30). */
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  { duringTurn: false, enters: 1 },
  { duringTurn: true, enters: 2 },
])("C-CODEX-30 a recorded start leaves $enters Enter(s) when a still-visible draft was pasted duringTurn=$duringTurn", async ({
  duringTurn,
  enters,
}) => {
  const { session, attach, append, poll, paint } = await launch();
  const turn = boundaries("plain-turn").start;
  await attach();
  if (duringTurn) {
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-1",
      turn_id: turn.payload.turn_id,
      cwd: session.cwd,
      model: "gpt-6-luna",
      prompt: "previously submitted",
    });
  }
  const sent = session.sendGuidance("draft");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  append(turn);
  await poll();
  expect(
    session.statusDecisions().some(({ evidence }) => evidence === "rollout_turn_started"),
  ).toBe(true);
  await paint(codexTty(codexSmallComposer.replace("Ask Codex to do anything", "draft")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes.filter((write) => write === "\r")).toHaveLength(enters);
});
