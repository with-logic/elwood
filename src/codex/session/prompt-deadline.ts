/** Publish a content-free warning if an Enter remains unconfirmed (C-API-31). */
import { runContained } from "../../core/contained.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { ElwoodWarningEvent } from "../../core/types.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";

export function armPromptDeadline(
  session: SessionWarningSink & { readonly elwoodSessionId: string },
  confirmationMs: number,
  retire: () => void,
): NodeJS.Timeout {
  const timer = outsideStopInput(() =>
    setTimeout(() => {
      retire();
      const warning: ElwoodWarningEvent = {
        elwoodSessionId: session.elwoodSessionId,
        agent: "codex",
        source: "lifecycle",
        code: "prompt_start_unconfirmed",
        raw: "prompt_start_unconfirmed",
        severity: "warning",
        message: `Elwood could not confirm whether Codex accepted the prompt within ${confirmationMs / 1_000} seconds of Enter. Check the composer before sending the prompt again.`,
      };
      runContained(() => session.emitWarnings([warning]));
    }, confirmationMs),
  );
  timer.unref();
  return timer;
}
