/** Codex 0.178 queued free-text editor, including its wrapped title (C-QUESTION-04). */
import { expect, test, vi } from "vitest";
import { ptys } from "./helpers.ts";
import { launch } from "./rollout-turns-harness.ts";

// Recorded at 80 columns on Codex 0.178.0.
const titleRows = [
  "Which marker did the fixture count as completion, and did the last example",
  "finish before the cutoff used for the rest of the test run?",
] as const;
const title = titleRows.join(" ");
const answer = "The final output.";
const paste = `\x1b[200~${answer}\x1b[201~`;
const open = "\x1b[1;2D";
const header = "• Queued follow-up inputs";
const badge = `${header}\r\n? 1 question · 5s\r\n⇧← to answer\r\n› Ask Codex to do anything`;

function panel(rows: readonly string[], draft = "") {
  const editor = draft || "\x1b[2mType your answer\x1b[22m";
  const lines = [
    header,
    "",
    ...rows.map((row) => `  ${row}`),
    "",
    `  ${editor}`,
    "",
    "  enter submit   ⌃] skip   ⇧→ main prompt",
  ];
  return `${lines.join("\r\n")}\x1b[${rows.length + 4};${draft.length + 3}H\x1b[?25h`;
}

async function questionSession() {
  const h = await launch({ cols: 80, rows: 40 });
  await h.attach();
  const item = { type: "AgentMessage", id: "wrapped", delivery: "async", questions: [{ title }] };
  h.append({ type: "event_msg", payload: { type: "item_completed", item } });
  await h.poll();
  await h.paint(badge);
  const [request] = await h.session.listQuestions();
  const question = request?.questions[0];
  if (!(request && question)) throw new Error("The queued free-text question was not published.");
  const sendAnswer = () =>
    h.session.answerQuestions(request.id, [{ questionId: question.id, text: answer }], {
      timeoutMs: 1500,
    });
  const reply = {
    question: title,
    answer,
    questionItemId: '["request_user_input_async","wrapped",0]',
  };
  const accept = () =>
    h.append({
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [
          {
            type: "input_text",
            text: `<send_user_message_question_reply>\n${JSON.stringify([reply])}\n</send_user_message_question_reply>`,
          },
        ],
      },
    });
  return { ...h, sendAnswer, accept };
}

test.each([
  { initial: "expanded", screen: panel(titleRows), writes: [paste, "\r"] },
  { initial: "collapsed", screen: badge, writes: [open, paste, "\r"] },
])("C-QUESTION-04 answers a wrapped title once from the $initial editor", async ({
  screen,
  writes,
}) => {
  const h = await questionSession();
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === open) pty.emitData(`\x1b[2J\x1b[H${panel(titleRows)}`);
    if (keys === paste) pty.emitData(`\x1b[2J\x1b[H${panel(titleRows, answer)}`);
    if (keys === "\r") h.accept();
  };
  await h.paint(screen);
  const result = h.sendAnswer().catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(1600);
  expect(await result).toBeUndefined();
  expect(pty.writes).toEqual(writes);
  expect(await h.session.listQuestions()).toEqual([]);
});

test.each([
  ["different last row", [titleRows[0], "a different question?"], ""],
  ["extra title row", [...titleRows, "Or something else?"], ""],
  ["existing draft", titleRows, "A caller's unfinished answer."],
] as const)("C-QUESTION-04 refuses a wrapped editor with %s", async (_label, rows, draft) => {
  const h = await questionSession();
  await h.paint(panel(rows, draft));
  const rejected = expect(h.sendAnswer()).rejects.toMatchObject({ code: "question_answer_failed" });
  await vi.advanceTimersByTimeAsync(1600);
  await rejected;
  expect(ptys[0]!.writes).toEqual([]);
});
