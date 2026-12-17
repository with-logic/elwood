/** Start a fake Codex composer with authenticated submit hooks for prompt tests (PRD §5.4). */
import { onTestFinished } from "vitest";
import { resumeCodex, startCodex } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";
import { becomeReady, installFakes, ptys, tempDir } from "./helpers.ts";

export async function startCodexPromptSession({ resumed = false } = {}) {
  installFakes();
  const cwd = tempDir();
  const initial = await startCodex({ cwd });
  onTestFinished(() => initial.teardown());
  await becomeReady(initial.elwoodSessionId, cwd, { session_id: "codex-id" }, ptys.at(-1)!);
  if (resumed) await initial.stop();
  const session = resumed
    ? await resumeCodex({ cwd, elwoodSessionId: initial.elwoodSessionId })
    : initial;
  if (resumed) onTestFinished(() => session.teardown());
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
      session_id: "codex-id",
      hook_event_name: "UserPromptSubmit",
      prompt,
      turn_id: turnId,
    });
  return { session, pty, paint, trySubmit };
}
