/** Associate rendered completion with a verified Codex root (PRD §7A.3, C-TURN-04). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { ptyOutputPending } from "../../src/terminal/cursor.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, ptys, rolloutHeader } from "./helpers.ts";

const working = tty(capturedFrame("codex-0.174.0/composer/working-70"));
const idle = tty(capturedFrame("codex-0.174.0/composer/idle-70"));
const interrupted = tty(capturedFrame("codex-0.174.0/composer/interrupted-70"));

function recordedStart(name: "plain-turn" | "esc-interrupt") {
  const url = new URL(`../fixtures/codex-0.175.0/signals/${name}.jsonl`, import.meta.url);
  for (const line of readFileSync(url, "utf8").trimEnd().split("\n")) {
    const row: unknown = JSON.parse(line);
    if (isSurveyEntry(row) && row.source === "log" && row.name === "event_msg/task_started") {
      if (!(isRecord(row.detail) && isRecord(row.detail["payload"]))) break;
      return row.detail;
    }
  }
  throw new Error(`No root start for ${name}`);
}

async function launch() {
  const h = await start({ initialSize: { cols: 70, rows: 40 } }, { version: "0.175.0" });
  const path = join(h.cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  await becomeReady(h.session.elwoodSessionId, h.cwd, { transcript_path: path });
  const append = (record: unknown) => appendFileSync(path, `${JSON.stringify(record)}\n`);
  return { ...h, append };
}

const predecessor = recordedStart("plain-turn");
const startOfSuccessor = recordedStart("esc-interrupt");

function recordedSuccessor() {
  const payload = startOfSuccessor["payload"];
  if (!(isRecord(payload) && isRecord(payload["turn_attribution"])))
    throw new Error("Missing attribution");
  const successorId = "successor";
  return {
    ...startOfSuccessor,
    payload: {
      ...payload,
      turn_id: successorId,
      root_turn_id: successorId,
      turn_attribution: {
        ...payload["turn_attribution"],
        turn_id: successorId,
        root_turn_id: successorId,
      },
    },
  };
}

const successor = recordedSuccessor();

test.each([
  ["idle", idle],
  ["interrupt", interrupted],
] as const)("C-TURN-04 ignores the predecessor's delayed %s frame after a verified successor start", async (_kind, stale) => {
  const { session, append, paint, writes, statuses } = await launch();
  append(predecessor);
  await vi.advanceTimersByTimeAsync(250);
  await paint(working);
  expect(session.status).toBe("running");
  const queued = session.sendMessage("after successor");
  void queued.catch(() => {});
  const before = statuses.length;

  append(successor);
  await vi.advanceTimersByTimeAsync(250);
  await paint(stale);
  await vi.advanceTimersByTimeAsync(850);
  expect(statuses.slice(before)).toEqual([]);
  expect(writes()).toEqual([]);

  await paint(working);
  append(successor); // A duplicate start cannot invalidate this root's working frame.
  await vi.advanceTimersByTimeAsync(250);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(1_300);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rendered_turn_ended", to: "ready" }),
  );
  expect(writes()).toEqual([paste("after successor"), "\r"]);
  await queued;
});

test("C-TURN-04 predecessor output received before the successor cannot establish its work", async () => {
  const { session, append, paint, statuses, writes } = await launch();
  expect(session).toBeInstanceOf(CodexSessionImpl);
  append(predecessor);
  await vi.advanceTimersByTimeAsync(250);
  await paint(working);
  expect(session.status).toBe("running");
  const queued = session.sendMessage("after successor");
  void queued.catch(() => {});
  const before = statuses.length;

  ptys[0]!.emitData(`\u001b[2J\u001b[H${working}`);
  expect(ptyOutputPending(session.terminal)).toBe(true);
  append(successor);
  (session as CodexSessionImpl).scanTranscript();
  const settled = session.terminal.settled();
  await vi.advanceTimersByTimeAsync(0);
  await settled;
  await paint(idle);
  await vi.advanceTimersByTimeAsync(550);
  expect(statuses.slice(before)).toEqual([]);
  expect(writes()).toEqual([]);

  await paint(working);
  await paint(idle);
  await vi.advanceTimersByTimeAsync(1_300);
  expect(session.statusDecisions()).toContainEqual(
    expect.objectContaining({ evidence: "rendered_turn_ended", to: "ready" }),
  );
  expect(writes()).toEqual([paste("after successor"), "\r"]);
  await queued;
});
