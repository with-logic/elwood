/** Replay Codex's captured turn boundaries through a live session and fake PTY (§7A.3, C-CODEX-30). */
import { appendFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, ptys } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

import { boundaries, launch } from "./rollout-turns-harness.ts";

test.each([
  "plain-turn",
  "esc-interrupt",
  "rejected-turn",
] as const)("C-CODEX-30 the %s recording starts and ends a turn without repaint or Stop", async (scenario) => {
  const { session, attach, append, poll } = await launch();
  await attach();
  const { start, end } = boundaries(scenario);
  const statuses: string[] = [];
  session.on("status", (event) => statuses.push(event.status));
  append(start, start);
  await poll();
  expect(session.status).toBe("running");
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_started", from: "ready", to: "running" }),
  );
  append(end, end);
  await poll();
  expect(statuses).toEqual(["running", "ready"]);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", to: "ready" }),
  );
});

test.each([
  ["approval", codexCommandApprovalRender],
  ["interrupted-question", tty(capturedFrame("codex-0.171.0/questions/blocking-modal-single"))],
] as const)("C-CODEX-30 Escape in %s clears only its own blocked turn", async (scenario, modal) => {
  const { session, attach, append, poll, paint } = await launch();
  const { start, end } = boundaries(scenario);
  await attach();
  append(start);
  await poll();
  await paint(modal);
  expect(session.status).toBe("blocked");
  const sent = session.sendMessage("next turn");
  void sent.catch(() => {});
  append({ ...end, payload: { ...end.payload, turn_id: "older", root_turn_id: "older" } });
  await poll();
  expect(session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual([]);

  append(end);
  await poll();
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_ended", from: "blocked", to: "ready" }),
  );
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\x1b[200~next turn\x1b[201~", "\r"]);
});

test("C-CODEX-30 a turn end cannot clear a workspace trust gate", async () => {
  const { session, cwd, attach, append, poll, paint } = await launch();
  const { start, end } = boundaries("approval");
  await attach();
  append(start);
  await poll();
  await paint(codexCommandApprovalRender);
  await paint(tty(legacyTrustFor(cwd)));
  expect(session.status).toBe("blocked");
  append(end);
  await poll();
  expect(session.status).toBe("blocked");
  expect(ptys[0]!.writes).toEqual([]);
});

test.each([
  ["clean records", "", []],
  ["blank lines", "  \t\r\n", []],
  ["malformed records", "{bad}\n{also-bad}\n", ["unparseable"]],
] as const)("C-CODEX-30 the lazy SessionStart holds input across %s until the split end commits", async (_description, extra, expectedDrops) => {
  const { session, path, attach, append, poll } = await launch();
  const { start, end } = boundaries("startup-trust");
  append(start);
  const last = JSON.stringify(end);
  appendFileSync(path, extra + last.slice(0, 12));
  const drops: string[] = [];
  session.on("warning", (event) => {
    if (event.code === "transcript_records_dropped") drops.push(event.cause);
  });
  const sent = session.sendMessage("after first turn");
  void sent.catch(() => {});
  const statuses: string[] = [];
  session.on("status", (event) => statuses.push(event.status));
  await attach();
  await poll();
  expect(statuses).not.toContain("ready");
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rollout_turn_started" }),
  );
  expect(drops).toEqual(expectedDrops);
  appendFileSync(path, `${last.slice(12)}\n`);
  await poll();
  await vi.advanceTimersByTimeAsync(500);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\x1b[200~after first turn\x1b[201~", "\r"]);
});

test("C-CODEX-30 a missing rollout keeps the working and interrupted screen fallback", async () => {
  const { cwd, session, paint } = await launch();
  await becomeReady(session.elwoodSessionId, cwd);
  await paint(tty(capturedFrame("codex-0.174.0/composer/working-70")));
  expect(session.status).toBe("running");
  await paint(tty(capturedFrame("codex-0.174.0/composer/interrupted-70")));
  expect(session.status).toBe("ready");
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({
      evidence: "rendered_turn_ended",
      from: "running",
      to: "ready",
    }),
  );
});

test("C-API-76 a rollout end after the backstop releases startup names both causes", async () => {
  const { session, paint, cwd, append, attach, poll } = await launch();
  const { start: started, end } = boundaries("startup-trust");
  append(started);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "codex-1",
    turn_id: started.payload.turn_id,
    cwd,
    prompt: "held turn",
  });
  await paint(codexTty(capturedFrame("codex-0.164.0/boot/boot-composer").trimEnd()));
  await vi.advanceTimersByTimeAsync(61_000);
  await attach();
  expect(session.status).toBe("running");
  append(end);
  await poll();
  const ready = session.statusDecisions().find(({ to }) => to === "ready");
  expect(ready?.evidence).toBe("rollout_turn_ended");
  expect(ready?.reason).toContain("the readiness backstop released held input");
  expect(ready?.reason).toContain("task_complete");

  const next = boundaries("esc-interrupt");
  append(next.start, next.end);
  await poll();
  const later = session.statusDecisions().at(-1);
  expect(later?.evidence).toBe("rollout_turn_ended");
  expect(later?.reason).toContain("turn_aborted");
  expect(later?.reason).not.toContain("backstop");
});
