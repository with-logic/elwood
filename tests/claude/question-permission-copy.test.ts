/** Repaint recorded Claude questions and approvals with changed display copy (PRD §5.3/5.10). */
import { assert, expect, test, vi } from "vitest";
import { claudeDialogInputGraceMs } from "../../src/claude/dialog-input-grace.ts";
import { permissionFrame } from "../fixtures/claude-permission-declined.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { text as compactPicker } from "../unit/questions/compact-fixture.ts";
import { fixture } from "../unit/questions/helpers.ts";
import {
  composer,
  nativeQuestions,
  singleQuestionToolInput,
} from "../unit/questions/lifecycle-helpers.ts";
import { paste, start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { ready } from "./login-helpers.ts";

test.each([
  {
    name: "tabbed option",
    picker: fixture("freeform-questions").text,
    input: singleQuestionToolInput,
    from: "  2. Detailed (long)",
    to: "  2. Expanded (long)",
  },
  {
    name: "compact option",
    // The compact capture leaves the hardware cursor on the first option.
    picker: `${compactPicker}\x1b[5;3H`,
    input: { questions: nativeQuestions.slice(0, 1) },
    from: "    2. Blue",
    to: "    2. Indigo",
  },
])("C-QUESTION-03 changed $name copy cannot authorize an answer", async ({
  picker,
  input,
  from,
  to,
}) => {
  const h = await start({ initialSize: { cols: 140, rows: 45 } });
  const { session } = h;
  await ready(session.cwd, session);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "PermissionRequest",
    session_id: "claude-1",
    cwd: session.cwd,
    tool_name: "AskUserQuestion",
    tool_input: input,
    tool_use_id: "native",
  });
  await h.paint(picker);
  const [request] = await session.listQuestions();
  assert.isDefined(request);
  await vi.advanceTimersByTimeAsync(claudeDialogInputGraceMs);
  const drift = picker.replace(from, to);
  expect(drift).not.toBe(picker);
  await h.paint(drift);
  const queued = session.sendMessage("after question");
  void queued.catch(() => undefined);
  const question = request.questions[0]!;
  const answering = session.answerQuestions(
    request.id,
    [{ questionId: question.id, optionIds: [question.options[1]!.id] }],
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
  expect(h.writes()).toEqual([]);
  await h.draw(`\x1b[2J\x1b[H${claudeTty(composer().text)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(h.writes()).toEqual([paste("after question"), "\r"]);
  await queued;
});

async function startApprovalReplay() {
  const dialog = permissionFrame("dialog");
  const h = await start({ initialSize: dialog });
  await ready(h.session.cwd, h.session);
  const drift = dialog.text.replace("Do you want to proceed?", "Approve this action?");
  const changed = nativeFrameOutput({ ...dialog, text: drift });
  return { ...h, changed, dialog };
}

test("C-ATTN-02 Claude approval holds across a reworded repaint until native clearance", async () => {
  const { session, draw, writes, changed, dialog } = await startApprovalReplay();
  expect(changed).not.toBe(nativeFrameOutput(dialog));
  await draw(nativeFrameOutput(dialog));
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  await draw(changed);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(writes()).toEqual([]);
  expect(session.status).toBe("blocked");
  await draw(nativeFrameOutput(permissionFrame("declined")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("after approval"), "\r"]);
  await queued;
});

test("C-ATTN-02 Claude approval holds on unfamiliar first paint until native clearance", async () => {
  const { session, draw, writes, warnings, changed } = await startApprovalReplay();
  await draw(changed);
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(writes()).toEqual([]);
  expect(
    warnings.filter((w) => w.code === "screen_unrecognized" && w.check === "input_target"),
  ).toHaveLength(1);
  await draw(nativeFrameOutput(permissionFrame("declined")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("after approval"), "\r"]);
  await queued;
});
