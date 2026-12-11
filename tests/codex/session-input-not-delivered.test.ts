/** Codex warns once when a submitted prompt has no observed turn (PRD §5.3, C-CODEX-30). */
import { expect, test, vi } from "vitest";
import type { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test("C-CODEX-30 five seconds after the physical Enter, a lost prompt warns and holds the next message", async () => {
  const { session, warnings, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendMessage("lost-draft");
  void session.sendMessage("next-message").catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  expect(writes()).toEqual(["\u001b[200~lost-draft\u001b[201~", "\r"]);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(warnings.map((warning) => warning.code)).not.toContain("input_not_delivered");
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings).toContainEqual(
    expect.objectContaining({ code: "input_not_delivered", raw: "input_not_delivered" }),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warnings.filter((warning) => warning.code === "input_not_delivered")).toHaveLength(1);
  expect(writes()).toHaveLength(2);
  expect(session.status).toBe("running");
});

test.each([
  { duringTurn: false, enters: 1 },
  { duringTurn: true, enters: 2 },
])("C-CODEX-30 a recorded start leaves $enters Enter(s) when a still-visible draft was pasted duringTurn=$duringTurn", async ({
  duringTurn,
  enters,
}) => {
  const { session, paint, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const monitor = (session as CodexSessionImpl).inputConfirmation;
  if (duringTurn) monitor.turnStarted();
  const sent = session.sendGuidance("draft");
  await vi.advanceTimersByTimeAsync(150);
  await sent;
  monitor.turnStarted("rollout");
  await paint(codexTty(codexSmallComposer.replace("Ask Codex to do anything", "draft")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes().filter((write) => write === "\r")).toHaveLength(enters);
});
