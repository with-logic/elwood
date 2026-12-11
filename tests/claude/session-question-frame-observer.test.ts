/** Report listener failures when a rendered frame releases a question (C-API-72). */
import { afterEach, expect, test } from "vitest";
import type { ElwoodActivityEvent, ElwoodWarningEvent } from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

test("C-API-72 a question's rendered clearance reports a throwing status listener once", async () => {
  const { session, pty, hook } = await questionSession(
    singleQuestionToolInput,
    undefined,
    "native",
  );
  const warnings: ElwoodWarningEvent[] = [];
  const activities: ElwoodActivityEvent[] = [];
  const data: string[] = [];
  session.on("warning", (event) => warnings.push(event));
  session.on("activity", (event) => activities.push(event));
  session.on("terminal:data", (event) => data.push(event.data));
  const paint = async (body: string) => {
    const frame = `\x1b[2J\x1b[H${body}`;
    pty.emitData(frame);
    await session.terminal.settled();
    expect(data.at(-1)).toBe(frame);
  };

  await hook("PermissionRequest");
  const queued = session.sendMessage("deliver after question clearance");
  void queued.catch(() => undefined);
  await hook("PostToolUseFailure", { is_interrupt: true, error: "Interrupted" });
  expect(await session.listQuestions()).toEqual([]);
  expect(session.status).toBe("running");
  let failures = 0;
  session.on("status", ({ status }) => {
    if (status === "ready" || status === "blocked") {
      failures++;
      throw new Error("question clearance observer");
    }
  });
  await paint(claudeTty(composer().text));
  await queued;
  expect(pty.writes).toEqual(["\x1b[200~deliver after question clearance\x1b[201~", "\r"]);
  await expect
    .poll(() => warnings.map((warning) => warning.code))
    .toEqual(["frame_observer_failed"]);
  expect(warnings).toMatchObject([{ raw: "frame_observer_failed", source: "lifecycle" }]);
  expect(activities.filter(({ kind }) => kind === "warning")).toMatchObject([
    { label: "frame_observer_failed", raw: warnings[0] },
  ]);

  await paint("Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n\r\nEsc to cancel");
  expect(failures).toBe(2);
  expect(warnings).toHaveLength(1);
});
