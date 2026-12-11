/** Repaint recorded Codex questions and approvals with changed display copy (PRD §5.3/7A.5). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, expect, test, vi } from "vitest";
import { codexCommandApprovalRender } from "../fixtures/codex-command-approval-render.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { captured, records } from "../unit/codex-questions/helpers.ts";
import { paste, start } from "./backstop-harness.ts";
import { becomeReady, rolloutHeader } from "./helpers.ts";

test("C-QUESTION-04 changed Codex option copy cannot authorize an answer", async () => {
  const h = await start({ initialSize: { cols: 140, rows: 45 } });
  const { session, cwd, paint, writes } = h;
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, rolloutHeader(), { mode: 0o600 });
  await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
  const blockingQuestionRecords = records("blocking-records.json");
  appendFileSync(path, `${JSON.stringify(blockingQuestionRecords[0])}\n`);
  const capture = captured("blocking-modal-first.txt");
  const picker = capture.text;
  const caret = `\x1b[${capture.cursorRow + 1};1H`;
  await paint(`${tty(picker)}${caret}`);
  // The rollout watcher scans the appended request every 250 ms.
  const rolloutScanWindowMs = 350;
  await vi.advanceTimersByTimeAsync(rolloutScanWindowMs);
  const [request] = await session.listQuestions();
  assert.isDefined(request);
  const drift = picker.replace("› 1. Amber", "› 1. Gold");
  expect(drift).not.toBe(picker);
  await paint(`${tty(drift)}${caret}`);
  const queued = session.sendMessage("after question");
  void queued.catch(() => undefined);
  const answering = session.answerQuestions(
    request.id,
    request.questions.map((question) => ({
      questionId: question.id,
      optionIds: [question.options[0]!.id],
    })),
    { timeoutMs: 5_000 },
  );
  const rejected = vi.fn();
  void answering.catch(rejected);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(rejected).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      code: "question_answer_failed",
      details: { category: "adapter", state: "untouched" },
    }),
  );
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
  const remainingRecords = blockingQuestionRecords
    .slice(1)
    .map((record) => `${JSON.stringify(record)}\n`);
  appendFileSync(path, remainingRecords.join(""));
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("after question"), "\r"]);
  await queued;
});

async function startApprovalReplay() {
  const h = await start({
    initialSize: { cols: 100, rows: 30 },
  });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const changed = codexCommandApprovalRender.replace(
    "Would you like to run the following command?",
    "Approve this command?",
  );
  return { ...h, changed };
}

test("C-ATTN-02 Codex approval holds across a reworded repaint until native clearance", async () => {
  const { session, draw, writes, changed, paint } = await startApprovalReplay();
  expect(changed).not.toBe(codexCommandApprovalRender);
  await draw(codexCommandApprovalRender);
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  await draw(changed);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(writes()).toEqual([]);
  expect(session.status).toBe("blocked");
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("after approval"), "\r"]);
  await queued;
});

test("C-ATTN-02 Codex approval holds on unfamiliar first paint until native clearance", async () => {
  const { session, draw, writes, warnings, changed, paint } = await startApprovalReplay();
  await draw(changed);
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(writes()).toEqual([]);
  expect(
    warnings.filter((w) => w.code === "screen_unrecognized" && w.check === "input_target"),
  ).toHaveLength(1);
  await paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("after approval"), "\r"]);
  await queued;
});

test("C-ATTN-02 a changed queued-editor footer still holds ordinary input until the composer returns", async () => {
  const h = await start({ initialSize: { cols: 140, rows: 45 } });
  await becomeReady(h.session.elwoodSessionId, h.cwd);
  const original = captured("async-editor-first.txt").text;
  const changed = original.replace("⇧← next question", "⇧← NEXT QUESTION");
  expect(changed).not.toBe(original);
  await h.paint(tty(changed));
  const sent = h.session.sendMessage("after editor");
  void sent.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([]);
  await h.paint(codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("after editor"), "\r"]);
  await sent;
});
