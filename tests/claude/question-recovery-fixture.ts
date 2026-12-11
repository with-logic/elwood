/** Drive and observe Claude's missing-question-ending deadline through its public session (PRD §5.10). */
import { vi } from "vitest";
import type {
  ClaudeHookHandlers,
  ElwoodActivityEvent,
  ElwoodWarningEvent,
} from "../../src/index.ts";
import { claudeTty } from "../fixtures/trust-composer.ts";
import { composer, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { questionSession } from "./question-session-helpers.ts";

export const idleFrame = `\x1b[2J\x1b[H${claudeTty(composer().text)}`;
export const heldMessage = "held during question recovery";
export const delivery = [`\x1b[200~${heldMessage}\x1b[201~`, "\r"];

export async function recoverySession(hooks?: ClaudeHookHandlers) {
  const h = await questionSession(singleQuestionToolInput, hooks, "native");
  const warnings: ElwoodWarningEvent[] = [];
  const activities: ElwoodActivityEvent[] = [];
  h.session.on("warning", (event) => warnings.push(event));
  h.session.on("activity", (event) => {
    if (event.kind === "warning") activities.push(event);
  });
  const queue = () => {
    const sent = h.session.sendMessage(heldMessage);
    void sent.catch(() => undefined);
    return sent;
  };
  // Xterm settles asynchronously. Keep the real hook IPC/setImmediate barrier.
  const startClock = () =>
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const paint = async (frame = idleFrame) => {
    h.pty.emitData(frame);
    await vi.advanceTimersByTimeAsync(100);
    await h.session.terminal.settled();
  };
  return { ...h, warnings, activities, queue, startClock, paint };
}
