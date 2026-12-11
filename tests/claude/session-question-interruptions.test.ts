/** Claude interrupted question delivery survives hook and frame ordering (C-QUESTION-03). */
import { afterEach, expect, test } from "vitest";
import type { ElwoodQuestionEvent } from "../../src/core/questions/types.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

async function setup() {
  const h = await questionSession(singleQuestionToolInput, undefined, "native");
  const events: ElwoodQuestionEvent[] = [];
  h.session.on("question", (event) => events.push(event));
  const paint = async (prefix = "") => {
    h.pty.emitData(`\x1b[2J\x1b[H${claudeTty(prefix + composer().text)}`);
    await h.session.terminal.settled();
  };
  return { ...h, events, paint };
}

const held = "deliver after interruption";
const paste = `\x1b[200~${held}\x1b[201~`;

test.each([
  true,
  false,
])("a failure hook flagged as an interrupt releases queued delivery, idle first=%s", async (idleFirst) => {
  const h = await setup();
  await h.hook("PermissionRequest");
  const [request] = await h.session.listQuestions();
  const sent = h.session.sendMessage(held);
  void sent.catch(() => undefined);
  if (idleFirst) await h.paint();
  await h.hook("PostToolUseFailure", { is_interrupt: true, error: "Interrupted" });
  if (!idleFirst) await h.paint();
  expect(h.events).toEqual([
    expect.objectContaining({ phase: "raised", request }),
    expect.objectContaining({ phase: "closed", request, reason: "cancelled" }),
  ]);
  await expect.poll(() => h.pty.writes).toContain(paste);
  await sent;
  expect(h.pty.writes).toEqual([paste, "\r"]);
});

test("a fresh interruption banner settles interrupt and releases a held message once", async () => {
  const h = await setup();
  await h.hook("PermissionRequest");
  const [request] = await h.session.listQuestions();
  const sent = h.session.sendMessage(held);
  const interrupted = h.session.interrupt();
  void sent.catch(() => undefined);
  void interrupted.catch(() => undefined);
  await expect.poll(() => h.pty.writes).toContain("\x1b");
  const banner = "  ⎿  Interrupted · What should Claude do instead?\n";
  await h.paint(banner);
  expect(await h.session.listQuestions()).toEqual([]);
  await interrupted;
  await sent;
  expect(h.pty.writes).toEqual(["\x1b", paste, "\r"]);
  expect(h.events.at(-1)).toMatchObject({ phase: "closed", request, reason: "cancelled" });

  await h.hook("PermissionRequest", { tool_use_id: "successor" });
  await h.paint(banner);
  expect(h.session.status).toBe("blocked");
  expect(await h.session.listQuestions()).toHaveLength(1);
});
