/** Start a fake Codex composer with authenticated submit hooks for prompt tests (PRD §5.4). */
import { onTestFinished } from "vitest";
import {
  type CodexHookEventFor,
  type CodexSessionApi,
  type ElwoodDeliveryEvent,
  resumeCodex,
  startCodex,
} from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { becomeReady, dispatchStop, installFakes, ptys, tempDir } from "./helpers.ts";

const nativeSessionId = "codex-id";

export async function startCodexPromptSession({ resumed = false } = {}) {
  installFakes();
  const cwd = tempDir();
  const initial = await startCodex({ cwd });
  onTestFinished(() => initial.teardown());
  await becomeReady(initial.elwoodSessionId, cwd, { session_id: nativeSessionId }, ptys.at(-1)!);
  return resumed ? resumeCodexPromptSession(initial) : promptFixture(initial);
}

export async function resumeCodexPromptSession(previous: CodexSessionApi) {
  const { cwd, elwoodSessionId } = previous;
  await previous.stop();
  const session = await resumeCodex({ cwd, elwoodSessionId });
  onTestFinished(() => session.teardown());
  return promptFixture(session);
}

async function promptFixture(session: CodexSessionApi) {
  const { cwd } = session;
  const pty = ptys.at(-1)!;
  const paint = async () => {
    pty.emitData(`\x1b[2J\x1b[H${codexTty(codexSmallComposer)}`);
    await session.terminal.settled();
  };
  await paint();
  await session.waitForStatus((status) => status === "ready");
  const trySubmit = (prompt: string, turnId = "native-turn") =>
    pty.dispatchHook(session.elwoodSessionId, {
      cwd,
      session_id: nativeSessionId,
      hook_event_name: "UserPromptSubmit",
      prompt,
      turn_id: turnId,
    } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const tryStop = (turnId: string) => dispatchStop(pty, session, turnId, nativeSessionId);
  return { session, pty, paint, trySubmit, tryStop };
}

export async function startCodexPromptSessionWithReceipts({ resumed = false } = {}) {
  const h = await startCodexPromptSession({ resumed });
  const receipts: ElwoodDeliveryEvent[] = [];
  h.session.on("delivery", (event) => receipts.push(event));
  const send = (text: string, sendId: string) =>
    h.session.sendPrompt(text, { inputTarget: "unchecked", sendId });
  return { ...h, receipts, send };
}
