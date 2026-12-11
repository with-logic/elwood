/** Codex warns once when a submitted prompt has no observed turn (PRD §5.7). */
import { expect, test, vi } from "vitest";
import { codexSmallComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { becomeReady } from "./helpers.ts";

test("C-API-31 five seconds after the physical Enter, a lost prompt warns and holds the next message", async () => {
  const { session, warnings, writes } = await start();
  await becomeReady(session.elwoodSessionId, session.cwd);
  const first = session.sendMessage("lost-draft");
  void session.sendMessage("next-message").catch(() => undefined);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  expect(writes()).toEqual(["\u001b[200~lost-draft\u001b[201~", "\r"]);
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
  });
  expect(JSON.stringify(warning)).not.toMatch(/lost-draft|next-message/);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warnings.filter((warning) => warning.code === "prompt_start_unconfirmed")).toHaveLength(1);
  expect(writes()).toHaveLength(2);
  expect(session.status).toBe("running");
});

test("C-API-31 a fresh working frame confirms Enter when rollout records are unavailable", async () => {
  const { session, warnings, paint } = await start();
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
