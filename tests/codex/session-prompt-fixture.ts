/** Start a fake Codex composer with authenticated submit hooks for prompt tests (PRD §5.4). */
import { onTestFinished } from "vitest";
import {
  type CodexHookEventFor,
  type CodexSessionApi,
  type ElwoodDeliveryEvent,
  resumeCodex,
  startCodex,
  type TerminalSize,
} from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { becomeReady, dispatchStop, installFakes, ptys, tempDir } from "./helpers.ts";

const nativeSessionId = "codex-id";

type PromptDisplay = {
  readonly initialSize?: TerminalSize;
  readonly composerFrameOutput?: string;
};

type PromptSessionOptions = PromptDisplay & {
  readonly resumed?: boolean;
  readonly version?: string;
};

export async function startCodexPromptSession(options: PromptSessionOptions = {}) {
  const { resumed, version, ...display } = options;
  installFakes(version === undefined ? {} : { version });
  const { composerFrameOutput, initialSize } = display;
  const cwd = tempDir();
  const initial = await startCodex({ cwd, ...(initialSize && { initialSize }) });
  onTestFinished(() => initial.teardown());
  await becomeReady(initial.elwoodSessionId, cwd, { session_id: nativeSessionId }, ptys.at(-1)!);
  return resumed
    ? resumeCodexPromptSession(initial, display)
    : promptFixture(initial, composerFrameOutput);
}

export async function resumeCodexPromptSession(
  previous: CodexSessionApi,
  { initialSize, composerFrameOutput }: PromptDisplay = {},
) {
  const { cwd, elwoodSessionId } = previous;
  await previous.stop();
  const session = await resumeCodex({ cwd, elwoodSessionId, ...(initialSize && { initialSize }) });
  onTestFinished(() => session.teardown());
  return promptFixture(session, composerFrameOutput);
}

async function promptFixture(session: CodexSessionApi, composerFrameOutput?: string) {
  const { cwd } = session;
  const pty = ptys.at(-1)!;
  const paint = async () => {
    pty.emitData(composerFrameOutput ?? `\x1b[2J\x1b[H${codexTty(codexSmallComposer)}`);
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
