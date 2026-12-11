/** Startup exit detail shared by Codex readiness waits and the headless CLI (§5.7). */
import { activityFromTerminalExit } from "../../core/activity/index.ts";
import { elwoodError } from "../../core/errors.ts";
import type { TypedEmitter } from "../../events/emitter.ts";
import type { PtyExit } from "../../pty/types.ts";
import { finishSessionExit } from "../../runtime/session/exit.ts";
import type { CodexEventMap } from "./types.ts";

const startupExitErrors = new WeakMap<object, ReturnType<typeof elwoodError>>();

export function codexPreReadyExitMessage(exitCode: number, errorLine?: string): string {
  const reason = errorLine === undefined ? "." : `: ${errorLine}`;
  return `Codex exited with code ${exitCode} before ready${reason}`;
}

function rememberCodexStartupExitError(session: object, exit: PtyExit, errorLine?: string): void {
  startupExitErrors.set(
    session,
    elwoodError("session_not_running", codexPreReadyExitMessage(exit.exitCode, errorLine), {
      exitCode: exit.exitCode,
      signal: exit.signal,
    }),
  );
}

export function codexStartupExitError(session: object | undefined) {
  return session === undefined ? undefined : startupExitErrors.get(session);
}

export function finishCodexExit(
  session: { readonly elwoodSessionId: string; readonly everReady: boolean; submitExit(): void },
  exit: PtyExit,
  errorLine: () => string | undefined,
  emitter: Pick<TypedEmitter<CodexEventMap>, "emit">,
): void {
  finishSessionExit(
    () => {
      if (!session.everReady) rememberCodexStartupExitError(session, exit, errorLine());
      const { elwoodSessionId } = session;
      emitter.emit("terminal:exit", { elwoodSessionId, ...exit });
      emitter.emit("activity", activityFromTerminalExit("codex", elwoodSessionId, exit.exitCode));
    },
    () => session.submitExit(),
  );
}
