/** Claude interrupted question delivery survives hook and frame ordering (C-QUESTION-03). */
import { afterEach, expect, test } from "vitest";
import type { ClaudeHookHandlers } from "../../src/claude/hooks/index.ts";
import type { ElwoodQuestionEvent } from "../../src/core/questions/types.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

afterEach(disposeQuestionSessions);

async function setup(hooks?: ClaudeHookHandlers) {
  const h = await questionSession(singleQuestionToolInput, hooks, "native");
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
])("C-QUESTION-03 a failure hook flagged as an interrupt releases queued delivery, idle first=%s", async (idleFirst) => {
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

test.each([
  true,
  false,
])("C-QUESTION-03 a native interruption releases a withdrawn question, idle first=%s", async (idleFirst) => {
  const h = await setup({
    PreToolUse: { AskUserQuestion: () => ({ permissionDecision: "deny" }) },
  });
  const warnings: string[] = [];
  h.session.on("warning", (event) => warnings.push(event.code));
  await h.hook("PermissionRequest");
  const [request] = await h.session.listQuestions();
  const sent = h.session.sendMessage(held);
  void sent.catch(() => undefined);
  await h.hook("PreToolUse");
  expect(h.session.status).toBe("running");
  if (idleFirst) await h.paint();
  expect(h.pty.writes).toEqual([]);
  await h.hook("PostToolUseFailure", { is_interrupt: true, error: "Interrupted" });
  if (!idleFirst) await h.paint();
  expect(h.events).toEqual([
    expect.objectContaining({ phase: "raised", request }),
    expect.objectContaining({ phase: "closed", request, reason: "unavailable" }),
  ]);
  await expect.poll(() => h.pty.writes).toContain(paste);
  await sent;
  expect(h.pty.writes).toEqual([paste, "\r"]);
  expect(warnings).not.toContain("question_end_unconfirmed");
});

test("C-QUESTION-03 a fresh interruption banner settles interrupt and releases a held message once", async () => {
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

test("a dismissal banner without its composer cannot deliver held input into the next permission dialog", async () => {
  const h = await setup();
  await h.hook("PermissionRequest");
  const sent = h.session.sendMessage(held);
  void sent.catch(() => undefined);
  await h.hook("PostToolUseFailure", { is_interrupt: true, error: "Interrupted" });
  expect(await h.session.listQuestions()).toEqual([]);
  expect(h.session.status).toBe("running");

  h.pty.emitData("\x1b[2J\x1b[H  ⎿  Interrupted · What should Claude do instead?");
  await h.session.terminal.settled();
  expect(h.session.status).toBe("running");
  expect(h.pty.writes).toEqual([]);
  expect(h.session.statusDecisions().at(-1)).toMatchObject({
    evidence: "rendered_turn_ended",
    reason: "ignored: Question dismissal awaits an idle composer",
  });

  h.pty.emitData(
    "\x1b[2J\x1b[HDo you want to run this tool?\r\n❯ 1. Yes\r\n  2. No\r\nEsc to cancel",
  );
  await h.session.terminal.settled();
  expect(h.session.status).toBe("blocked");
  expect(h.pty.writes).toEqual([]);
  await h.paint();
  await sent;
  expect(h.pty.writes).toEqual([paste, "\r"]);
  expect(
    h.session
      .statusDecisions()
      .filter((d) => d.to === "ready")
      .at(-1),
  ).toMatchObject({
    evidence: "blocking_prompt_cleared",
    reason: "applied: blocked became ready",
  });
});
