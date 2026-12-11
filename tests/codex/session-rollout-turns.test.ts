/** Replay Codex's captured turn boundaries through a live session and fake PTY (§7A.3, C-CODEX-30). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { type CodexSessionApi, startCodex } from "../../src/index.ts";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  try {
    for (const session of sessions.splice(0)) await session.teardown();
  } finally {
    resetFakes();
  }
});

function boundaries(scenario: string) {
  const file = new URL(`../fixtures/codex-0.175.0/signals/${scenario}.jsonl`, import.meta.url);
  const records = readFileSync(file, "utf8")
    .trimEnd()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          source: string;
          name: string;
          detail?: { type: string; payload: { type: string; turn_id: string }; timestamp: string };
        },
    );
  const boundary = (names: readonly string[]) => {
    const record = records.find((row) => row.source === "log" && names.includes(row.name))?.detail;
    if (!record) throw new Error(`Missing ${names.join("/")} in ${scenario}`);
    return { type: record.type, payload: record.payload, timestamp: record.timestamp };
  };
  return {
    start: boundary(["event_msg/task_started"]),
    end: boundary(["event_msg/task_complete", "event_msg/turn_aborted"]),
  };
}

async function launch() {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, '{"type":"session_meta","payload":{"id":"codex-1"}}\n', { mode: 0o600 });
  const session = await startCodex({ cwd });
  sessions.push(session);
  vi.useFakeTimers();
  const attach = () => becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
  const append = (...items: readonly unknown[]) => {
    for (const item of items) appendFileSync(path, `${JSON.stringify(item)}\n`);
  };
  const poll = () => vi.advanceTimersByTimeAsync(300);
  const paint = async (bytes: string) => {
    ptys[0]!.emitData(`\x1b[2J\x1b[H${bytes}`);
    await vi.advanceTimersByTimeAsync(10);
    await session.terminal.settled();
  };
  return { session, cwd, attach, append, poll, paint };
}

test.each([
  "plain-turn",
  "esc-interrupt",
  "rejected-turn",
])("C-CODEX-30 the %s recording starts and ends a turn without repaint or Stop", async (scenario) => {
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
])("C-CODEX-30 Escape in %s clears only its own blocked turn", async (scenario, modal) => {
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

test("C-CODEX-30 the lazy SessionStart cannot release a message into the first turn", async () => {
  const { session, attach, append, poll } = await launch();
  const { start, end } = boundaries("startup-trust");
  append(start);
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
  append(end);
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
