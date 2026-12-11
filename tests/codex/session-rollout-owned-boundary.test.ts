/** A classified Escape still settles its accepted ergonomic turn when rollout arbitration delays ready (§5.8). */
import { expect, test, vi } from "vitest";
import { codexTurnIdentity } from "../../src/codex/accepted-turn.ts";
import { runTurn } from "../../src/core/simple/turn.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { ptys } from "./helpers.ts";
import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  "rollout",
  "fallback",
])("C-CODEX-30 the %s ready settles an accepted interrupted stream", async (source) => {
  const { session, append, attach, paint, poll } = await launch();
  const { start, end } = boundaries("esc-interrupt");
  await attach();
  await paint(codexTty(codexComposer));
  const turn = runTurn(session, "owned", {
    readNativeTurn: codexTurnIdentity,
    fallbackQuietMs: 10,
  });
  let settled = false;
  void turn.boundary.then(() => {
    settled = true;
  });
  await vi.advanceTimersByTimeAsync(200);
  expect(ptys[0]!.writes).toContain("\r");
  append(start);
  await poll();
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: start.payload.turn_id,
    model: "gpt-6-luna",
    prompt: "owned",
  });
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  expect(session.status).toBe("running");
  expect(settled).toBe(false);
  if (source === "rollout") append(end);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("ready");
  // Release the ergonomic paste receipt with a positively empty composer.
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(200);
  expect(settled).toBe(true);
});

test("C-CODEX-30 a deferred render from an older turn leaves the accepted stream pending", async () => {
  const { session, append, attach, paint, poll } = await launch();
  const older = boundaries("startup-trust");
  const owned = boundaries("esc-interrupt");
  await attach();
  await paint(codexTty(codexComposer));
  const turn = runTurn(session, "owned", {
    readNativeTurn: codexTurnIdentity,
    fallbackQuietMs: 10,
  });
  const settled = vi.fn();
  void turn.boundary.then(settled);
  await vi.advanceTimersByTimeAsync(200);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    cwd: session.cwd,
    turn_id: owned.start.payload.turn_id,
    prompt: "owned",
  });
  const finishRenderedTurn = async (records: typeof owned) => {
    append(records.start);
    await poll();
    await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
    await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
    append(records.end);
    await poll();
    expect(session.status).toBe("ready");
    await paint(codexTty(codexComposer));
    await vi.advanceTimersByTimeAsync(200);
  };
  // The submit hook arrived before the next rollout poll read the previous turn.
  await finishRenderedTurn(older);
  expect(settled).not.toHaveBeenCalled();
  await finishRenderedTurn(owned);
  expect(settled).toHaveBeenCalledOnce();
});
