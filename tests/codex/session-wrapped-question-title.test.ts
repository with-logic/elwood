/** Codex queued editors, including their wrapped titles (C-QUESTION-04). */
import { expect, test, vi } from "vitest";
import { ptys } from "./helpers.ts";
import {
  answer,
  badge,
  choicePanel,
  choices,
  finishAnswer,
  open,
  panel,
  paste,
  questionSession,
  titleRows,
} from "./wrapped-question-fixture.ts";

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
  expect(await finishAnswer(h.sendAnswer())).toBeUndefined();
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

test.each([
  titleRows,
  [titleRows[0], "3. Follow the applicable policy."] as const,
  [titleRows[0], "› 1. Follow the applicable policy."] as const,
  [titleRows[0], "2 of 3"] as const,
])("C-QUESTION-04 submits a choice below a wrapped queued title (%s)", async (...rows) => {
  const h = await questionSession(choices, rows);
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === open) pty.emitData(`\x1b[2J\x1b[H${choicePanel(rows)}`);
    if (keys === "\r") h.accept();
  };
  expect(await finishAnswer(h.sendAnswer())).toBeUndefined();
  expect(pty.writes).toEqual([open, "\r"]);
  expect(await h.session.listQuestions()).toEqual([]);
});
