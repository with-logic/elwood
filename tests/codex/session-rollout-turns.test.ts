/** Replay Codex's captured turn boundaries through a live session and fake PTY (§7A.3, C-CODEX-30). */
import { expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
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

test("C-CODEX-30 a message queued by the start record's listener waits for the end", async () => {
  const { session, attach, append, poll } = await launch();
  const { start, end } = boundaries("plain-turn");
  await attach();
  let seenStatus: string | undefined;
  let queued: Promise<unknown> | undefined;
  const unsubscribe = session.on("codex:transcript", () => {
    unsubscribe();
    seenStatus = session.status;
    queued = session.sendMessage("from the start listener");
    void queued.catch(() => {});
  });
  append(start);
  await poll();
  expect(seenStatus).toBe("running");
  expect(ptys[0]!.writes).toEqual([]);
  append(end);
  await vi.advanceTimersByTimeAsync(600);
  await queued;
  expect(ptys[0]!.writes).toEqual(["\x1b[200~from the start listener\x1b[201~", "\r"]);
});

test("C-CODEX-30 a rejected turn releases input after raw and failure delivery, even if a listener edits the record", async () => {
  const { session, attach, append, poll } = await launch();
  const { start, end } = boundaries("rejected-turn");
  await attach();
  append(start);
  await poll();
  const order: string[] = [];
  session.on("status", ({ status }) => order.push(status));
  session.on("codex:transcript", ({ item }) => {
    order.push(`raw:${session.status}`);
    if (isRecord(item) && isRecord(item["payload"]))
      Reflect.set(item["payload"], "turn_id", "other");
  });
  session.on("activity", ({ kind }) => {
    if (kind === "turn_failure") order.push(`failure:${session.status}`);
  });
  append(end);
  await poll();
  expect(order).toEqual(["raw:running", "failure:running", "ready"]);
});
