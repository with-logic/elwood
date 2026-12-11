/**
 * Guidance written while Claude's turn runs claims its caller ID through the hook Claude fires
 * under the running turn's prompt ID, with the working composer as its empty-input proof
 * (PRD §5.4, C-API-71). Replays the 2.1.332 captures through the real session wiring.
 */
import { afterEach, expect, onTestFinished, test } from "vitest";
import type { ElwoodDeliveryEvent } from "../../src/index.ts";
import { claudeWorkingComposer } from "../fixtures/claude-working-composer.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { fixture } from "../unit/questions/helpers.ts";
import { singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { paintTurnEnd } from "./guidance-session-helpers.ts";
import { resetFakes } from "./helpers.ts";
import { startPromptActivitySession } from "./session-user-activity-helpers.ts";

afterEach(resetFakes);

async function runningTurn() {
  const activity = await startPromptActivitySession();
  onTestFinished(() => activity.session.teardown());
  await activity.session.sendMessage("Run the tool.", { sendId: "turn" });
  await activity.submit("Run the tool.", "running");
  const paint = async (name: string) => {
    activity.pty.emitData(nativeFrameOutput(claudeWorkingComposer(name)));
    await activity.session.terminal.settled();
  };
  return { ...activity, paint };
}

test("C-API-71 C-QUESTION-03 verified guidance claims its caller ID and preserves question turn ownership", async () => {
  const { session, pty, paint, submit, hook, messages } = await runningTurn();
  await paint("working-empty");
  await session.sendGuidance("Note one.", { sendId: "guidance-1" });
  await submit("Note one.", "running");
  await paint("queued-messages");
  await session.sendGuidance("Note two.", { sendId: "guidance-2" });
  // Claude may open the question while it is still screening the queued guidance.
  await hook({
    hook_event_name: "PermissionRequest",
    prompt_id: "running",
    tool_name: "AskUserQuestion",
    tool_input: singleQuestionToolInput,
    tool_use_id: "asked",
  });
  await submit("Note two.", "running");
  expect(messages().map((message) => [message.text, message.sendId, message.turnId])).toEqual([
    ["Run the tool.", "turn", "running"],
    ["Note one.", "guidance-1", "running"],
    ["Note two.", "guidance-2", "running"],
  ]);
  pty.emitData(`\x1b[2J\x1b[H${claudeTty(fixture("freeform-questions").text)}`);
  await session.terminal.settled();
  expect(await session.listQuestions()).toHaveLength(1);
  await hook({ hook_event_name: "StopFailure", prompt_id: "running", error: "rate_limit" });
  expect(await session.listQuestions()).toEqual([]);
});

test.each([
  false,
  true,
])("C-API-71 C-API-73 re-screening held guidance preserves the newer submission (ready first: %s)", async (readyFirst) => {
  const { session, paint, pty, submit, hook, messages } = await runningTurn();
  const screening = Promise.withResolvers<void>();
  const release = Promise.withResolvers<undefined>();
  const received: ElwoodDeliveryEvent[] = [];
  session.on("delivery", (event) => void received.push(event));
  session.on("hook:UserPromptSubmit", (event) => {
    if (event.prompt !== "Note one." || event["prompt_id"] !== "running") return;
    screening.resolve();
    return release.promise;
  });
  await paint("working-empty");
  await session.sendGuidance("Note one.", { sendId: "guidance-1" });
  const first = submit("Note one.", "running");
  try {
    await screening.promise;
    await paint("queued-messages");
    await session.sendGuidance("Note two.", { sendId: "guidance-2" });
    const interrupted = session.interrupt();
    try {
      expect(pty.writes.slice(-3)).toEqual(["\x1b[200~Note two.\x1b[201~", "\r", "\x1b"]);
      if (readyFirst) {
        await paintTurnEnd(session);
        await interrupted;
        expect(session.statusDecisions().at(-1)).toMatchObject({
          evidence: "rendered_turn_ended",
          to: "ready",
        });
      }
      await submit("Note one.", "after-interrupt");
      await submit("Note two.", "after-interrupt");
      expect({
        messages: messages().map((message) => [message.text, message.sendId, message.turnId]),
        receipts: received,
      }).toEqual({
        messages: [
          ["Run the tool.", "turn", "running"],
          ["Note one.", "guidance-1", "running"],
          ["Note two.", "guidance-2", "after-interrupt"],
        ],
        receipts: [
          {
            agent: "claude",
            elwoodSessionId: session.elwoodSessionId,
            sendId: "guidance-1",
            outcome: "delivered",
            turnId: "running",
          },
          {
            agent: "claude",
            elwoodSessionId: session.elwoodSessionId,
            sendId: "guidance-2",
            outcome: "delivered",
            turnId: "after-interrupt",
          },
        ],
      });
    } finally {
      // Claude eventually finishes the interrupted turn and the interrupt promise settles.
      await hook({ hook_event_name: "Stop" });
      await interrupted;
    }
  } finally {
    release.resolve(undefined);
    await first;
  }
});

test("C-API-71 a message under the running turn's prompt ID claims no caller ID", async () => {
  const { session, paint, submit, messages } = await runningTurn();
  await paint("working-empty");
  await session.sendPrompt("Not guidance.", { sendId: "prompt" });
  await submit("Not guidance.", "running");
  expect(messages()[1]).toMatchObject({ text: "Not guidance.", turnId: "running" });
  expect(messages()[1]).not.toHaveProperty("sendId");
});
