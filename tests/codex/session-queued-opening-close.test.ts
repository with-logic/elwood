/** Native closure and write settlement for Codex opening-only retries (C-QUESTION-02). */
import { expect, test, vi } from "vitest";
import { questionDefinitionCountLimit } from "../../src/codex/questions/limits.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { ptys } from "./helpers.ts";
import {
  badge,
  choicePanel,
  choices,
  finishAnswer,
  open,
  questionSession,
  titleRows,
} from "./wrapped-question-fixture.ts";

const composer = codexTty(
  "› Ask Codex to do anything\n\n  gpt-6.1 low · ~/.coal-harbor/workspaces/example",
);

test("C-QUESTION-02 a native composer releases an opener after the API request is replaced", async () => {
  const h = await questionSession(choices);
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  await h.paint("› Ask Codex to do anything");
  h.recordQuestion("Changed title while Codex has not painted the menu.");
  await h.poll();
  expect(await h.session.listQuestions()).toEqual([]);
  await h.paint(composer);
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("code", "question_not_found");
  expect(ptys[0]!.writes).toEqual([open]);

  const next = await h.publish(titleRows.join(" "), "successor");
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === open) pty.emitData(`\x1b[2J\x1b[H${choicePanel(titleRows)}`);
    if (keys === "\r") h.accept(titleRows.join(" "), "successor");
  };
  expect(await finishAnswer(h.sendAnswer(next))).toBeUndefined();
  expect(pty.writes).toEqual([open, open, "\r"]);
});

test.each([
  "original",
  "replacement",
])("C-QUESTION-02 host paint and unknown call output preserve the live %s request", async (requestKind) => {
  const h = await questionSession(choices);
  const pty = ptys[0]!;
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  const rows =
    requestKind === "original"
      ? titleRows
      : [titleRows[0], "Changed title under the same native badge."];
  const request = requestKind === "original" ? h.request : await h.publish(rows.join(" "));
  const paint = h.session.terminal.writeOutput(`\x1b[2J\x1b[H${composer}`);
  await vi.advanceTimersByTimeAsync(1);
  await paint;
  expect(await h.session.listQuestions()).toEqual([request]);
  h.append({
    type: "response_item",
    payload: { type: "function_call_output", call_id: "wrapped" },
  });
  await h.poll();
  expect(await h.session.listQuestions()).toEqual([request]);
  expect(await finishAnswer(h.sendAnswer(request))).toMatchObject({
    code: "question_answer_failed",
    details: {},
  });

  await h.paint(choicePanel(rows));
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === "\r") h.accept(rows.join(" "));
  };
  expect(await finishAnswer(h.sendAnswer(request))).toBeUndefined();
  expect(pty.writes).toEqual([open, "\r"]);
});

test("C-QUESTION-02 a host composer cannot retire an unpublished replacement", async () => {
  const h = await questionSession(choices);
  const pty = ptys[0]!;
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  await h.paint("› Ask Codex to do anything");
  const replacementRows = [titleRows[0], "Changed metadata for the same native question."];
  const replacementTitle = replacementRows.join(" ");
  h.recordQuestion(replacementTitle);
  await h.poll();
  const paint = h.session.terminal.writeOutput(`\x1b[2J\x1b[H${composer}`);
  await vi.advanceTimersByTimeAsync(1);
  await paint;
  expect(await h.session.listQuestions()).toEqual([]);

  await h.paint(choicePanel(replacementRows));
  const [replacement] = await h.session.listQuestions();
  expect(replacement).toBeDefined();
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === "\r") h.accept(replacementTitle);
  };
  expect(await finishAnswer(h.sendAnswer(replacement))).toBeUndefined();
  expect(pty.writes).toEqual([open, "\r"]);
});

test.each([
  "retained sibling",
  "empty call",
  "both retained",
])("C-QUESTION-02 a failed native call output releases a withdrawn opener (%s)", async (remaining) => {
  const h = await questionSession(choices);
  const recordQuestions = (titles: readonly string[]) =>
    h.append({
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "AgentMessage",
          id: "wrapped",
          delivery: "async",
          questions: titles.map((title) => ({ title, options: choices })),
        },
      },
    });
  recordQuestions([titleRows.join(" "), "Second question"]);
  await h.poll();
  await h.paint(badge.replace("1 question", "2 questions"));
  const original = await h.session.listQuestions();
  const second = original[1]!;
  expect(await finishAnswer(h.sendAnswer(second))).toHaveProperty("details.state", "staged");
  if (remaining !== "both retained")
    recordQuestions(remaining === "retained sibling" ? [titleRows.join(" ")] : []);
  await h.poll();
  const retained =
    remaining === "both retained" ? original : remaining === "retained sibling" ? [h.request] : [];
  expect(await h.session.listQuestions()).toEqual(retained);

  const output = (callId: string, output?: string) =>
    h.append({
      type: "response_item",
      payload: { type: "function_call_output", call_id: callId, output },
    });
  output("wrapped", '{"accepted":true,"note":"was cancelled before receiving a response"}');
  output("wrapped");
  output("wrapped", '["Tool call was cancelled before receiving a response"]');
  output("wrapped", '{"note":"Tool call was cancelled before receiving a response"');
  output("unrelated", '{"accepted":false}');
  await h.poll();
  expect(await h.session.listQuestions()).toEqual(retained);
  expect(await finishAnswer(h.sendAnswer(second))).toMatchObject({
    code: "question_answer_failed",
    details: {},
  });
  output(
    "wrapped",
    remaining === "retained sibling"
      ? '{"accepted":false}'
      : "Tool call was cancelled before receiving a response",
  );
  await h.poll();
  expect(await finishAnswer(h.sendAnswer(second))).toHaveProperty("code", "question_not_found");
  expect(ptys[0]!.writes).toEqual([open]);
});

test("C-QUESTION-02 a native reply settles a pending opener after metadata overflow", async () => {
  const h = await questionSession(choices);
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  h.append({
    type: "event_msg",
    payload: {
      type: "item_completed",
      item: {
        type: "AgentMessage",
        id: "oversized",
        delivery: "async",
        questions: Array.from({ length: questionDefinitionCountLimit + 1 }, () => ({
          title: "Over budget",
        })),
      },
    },
  });
  await h.poll();
  expect(await h.session.listQuestions()).toEqual([]);
  expect(await finishAnswer(h.sendAnswer())).toMatchObject({
    code: "question_answer_failed",
    details: {},
  });
  h.accept();
  await h.poll();
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("code", "question_not_found");
  expect(ptys[0]!.writes).toEqual([open]);
});
