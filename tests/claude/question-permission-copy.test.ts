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

test.each([
  "recognized repaint",
  "unfamiliar first paint",
] as const)("C-ATTN-02 Claude approval holds input through %s until native clearance", async (arrival) => {
  const knownFirst = arrival === "recognized repaint";

  const dialog = permissionFrame("dialog");
  const { session, draw, writes, warnings } = await start({ initialSize: dialog });
  await ready(session.cwd, session);
  const drift = dialog.text.replace("Do you want to proceed?", "Approve this action?");
  expect(drift).not.toBe(dialog.text);
  const changed = nativeFrameOutput({ ...dialog, text: drift });
  await draw(knownFirst ? nativeFrameOutput(dialog) : changed);
  const queued = session.sendMessage("after approval");
  void queued.catch(() => undefined);
  if (knownFirst) await draw(changed);
  // Let the two-minute input-target warning fire while this send can still recover.
  await vi.advanceTimersByTimeAsync(120_000);
  expect(writes()).toEqual([]);
  if (knownFirst) {
    expect(session.status).toBe("blocked");
  } else {
    expect(
      warnings.filter((w) => w.code === "screen_unrecognized" && w.check === "input_target"),
    ).toHaveLength(1);
  }
  await draw(nativeFrameOutput(permissionFrame("declined")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([paste("after approval"), "\r"]);
  await queued;
});
