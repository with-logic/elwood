/** Hold the control slot for one raw message's native submit echo (PRD §5.3). */
import { hasPromptText } from "../../core/activity/prompt-text.ts";
import type { WatchRawMessage } from "../../core/control-queue/types.ts";
import { deliveryTimeoutMs } from "../../core/delivery/receipt.ts";
import {
  acceptanceSignalForSession,
  isNativePromptSubmit,
} from "../../core/simple/acceptance-signal.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export function watchRawMessage(
  session: object,
  events: Pick<SessionStatusEmitter, "on">,
  callerInputSignal: () => AbortSignal,
): WatchRawMessage {
  return (signal) => {
    const settled = Promise.withResolvers<void>();
    let expected: { digest: string; callerInput: AbortSignal } | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const accepts = acceptanceSignalForSession(session);
    const off = events.on("hook", (event) => {
      if (
        expected === undefined ||
        expected.callerInput.aborted ||
        !isNativePromptSubmit(event) ||
        !hasPromptText(event.prompt)
      )
        return;
      if ("agent_id" in event && event.agent_id !== undefined) return;
      if (accepts.submittedDigest(event) === expected.digest) settled.resolve();
    });
    const abort = () => settled.resolve();
    signal.addEventListener("abort", abort, { once: true });

    return {
      beforeEnter(payload) {
        expected = { digest: accepts.pastedDigest(payload), callerInput: callerInputSignal() };
      },
      wait() {
        deadline = setTimeout(settled.resolve, deliveryTimeoutMs);
        deadline.unref?.();
        return settled.promise;
      },
      dispose() {
        clearTimeout(deadline);
        signal.removeEventListener("abort", abort);
        off();
      },
    };
  };
}
