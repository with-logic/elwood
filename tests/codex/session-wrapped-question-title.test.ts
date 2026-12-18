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

test.each([
  "mismatch",
  "delayed paint",
])("C-QUESTION-02 a request stays answerable after opening alone with %s", async (cause) => {
  const h = await questionSession(choices);
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  let reopened = false;
  pty.write = (keys) => {
    write(keys);
    if (keys === open) {
      if (reopened) pty.emitData(`\x1b[2J\x1b[H${choicePanel(titleRows)}`);
      else if (cause === "mismatch")
        pty.emitData(`\x1b[2J\x1b[H${choicePanel([titleRows[0], "changed trailing title"])}`);
    }
    if (keys === "\r") h.accept();
  };
  expect(await finishAnswer(h.sendAnswer())).toMatchObject({
    code: "question_answer_failed",
    details: { state: "staged" },
  });
  expect(pty.writes).toEqual([open]);
  expect(await h.session.listQuestions()).toEqual([h.request]);
  if (cause === "delayed paint") {
    await h.session.terminal.writeOutput(`\x1b[2J\x1b[H${choicePanel(titleRows)}`);
    for (const collapsed of [
      badge,
      badge.replace("· 5s", "· 2s"),
      badge.replace("1 question", "2 questions"),
    ]) {
      await h.paint(collapsed);
      const failure = await finishAnswer(h.sendAnswer());
      expect(failure).toMatchObject({ code: "question_answer_failed" });
      expect(failure).toHaveProperty("details", {});
    }
    expect(pty.writes).toEqual([open]);
  }

  await h.paint(choicePanel(titleRows));
  reopened = cause === "delayed paint";
  if (reopened) await h.paint(badge);
  expect(await finishAnswer(h.sendAnswer())).toBeUndefined();
  expect(pty.writes).toEqual(reopened ? [open, open, "\r"] : [open, "\r"]);
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-QUESTION-02 a replacement request does not release a pending menu opener", async () => {
  const h = await questionSession(choices);
  const pty = ptys[0]!;
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  const rows = [titleRows[0], "Check the procedure listed for your branch."];
  const replacement = await h.publish(rows.join(" "));
  expect(replacement.id).not.toBe(h.request.id);
  h.accept(rows.join(" "), "unrelated");
  await h.poll();
  const overlap = await finishAnswer(h.session.answerQuestions(replacement.id, []));
  expect(overlap).toMatchObject({ code: "question_answer_failed", details: {} });
  expect(pty.writes).toEqual([open]);

  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === "\r") h.accept(rows.join(" "));
  };
  await h.paint(choicePanel(rows));
  expect(await finishAnswer(h.sendAnswer(replacement))).toBeUndefined();
  expect(pty.writes).toEqual([open, "\r"]);
});

test("C-QUESTION-02 a native reply releases an opener after API request withdrawal", async () => {
  const h = await questionSession(choices);
  const pty = ptys[0]!;
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  await h.paint("› Ask Codex to do anything");
  h.recordQuestion("Changed title while Codex has not painted the menu.");
  await h.poll();
  expect(await h.session.listQuestions()).toEqual([]);
  h.accept();
  await h.poll();

  const next = await h.publish(titleRows.join(" "), "successor");
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === open) pty.emitData(`\x1b[2J\x1b[H${choicePanel(titleRows)}`);
    if (keys === "\r") h.accept(titleRows.join(" "), "successor");
  };
  expect(await finishAnswer(h.sendAnswer(next))).toBeUndefined();
  expect(pty.writes).toEqual([open, open, "\r"]);
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-QUESTION-02 an uncorrelated turn end leaves a live opener reserved", async () => {
  const h = await questionSession(choices);
  const pty = ptys[0]!;
  expect(await finishAnswer(h.sendAnswer())).toHaveProperty("details.state", "staged");
  h.append({ type: "event_msg", payload: { type: "task_complete", turn_id: "prior-turn" } });
  await h.poll();
  expect(await h.session.listQuestions()).toEqual([h.request]);
  expect(await finishAnswer(h.sendAnswer())).toMatchObject({
    code: "question_answer_failed",
    details: {},
  });
  expect(pty.writes).toEqual([open]);

  await h.paint(choicePanel(titleRows));
  const write = pty.write.bind(pty);
  pty.write = (keys) => {
    write(keys);
    if (keys === "\r") h.accept();
  };
  expect(await finishAnswer(h.sendAnswer())).toBeUndefined();
  expect(pty.writes).toEqual([open, "\r"]);
});
