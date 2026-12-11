/** Keep queued input out of a raw caller's draft after an abandoned clear (C-API-56). */
import type { ControlQueue } from "../../core/control-queue/index.ts";
import type { IdleSource } from "../../core/simple/native-idle.ts";
import { captureRenderProgress } from "../../terminal/cursor.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export function holdAfterComposerTakeover(
  queue: ControlQueue,
  session: Pick<SessionLifecycle, "terminal" | "closing">,
  events: SessionStatusEmitter,
  idle: IdleSource,
  readDraft: (() => string | undefined) | undefined,
  raw: string,
): void {
  queue.suspendReadiness();
  const release = queue.holdReadyInput();
  const closing = session.closing.signal;
  const rawText = raw.trim();
  const before = readDraft?.();
  const progressed = captureRenderProgress(session.terminal, "pty");
  let receipt: ReturnType<IdleSource["capture"]> | undefined;
  let readyAfterTakeover = false;
  const check = () => {
    if (!(readyAfterTakeover && receipt?.isIdle())) return;
    stop();
    release();
  };
  const offRender = idle.subscribe(() => {
    if (!receipt && rawText && progressed()) {
      const after = readDraft?.();
      // A late empty frame may be the old clear. First see the caller's text in
      // a changed native draft, then require new output for the empty frame.
      if (after !== before && after?.slice(2).includes(rawText)) receipt = idle.capture();
    }
    check();
  });
  const offStatus = events.on("status", ({ status }) => {
    // TypedEmitter delivers a snapshot, so a ready listener that typed raw keys
    // cannot subscribe this handler into the same readiness transition.
    readyAfterTakeover = status === "ready";
    check();
  });
  const offHook = events.on("hook", (hook) => {
    // A direct raw text-and-Enter write may be submitted before the draft paints.
    if (
      !receipt &&
      raw.endsWith("\r") &&
      rawText &&
      hook.hook_event_name === "UserPromptSubmit" &&
      "prompt" in hook &&
      hook.prompt === rawText
    )
      receipt = idle.capture();
  });
  const stop = () => {
    offStatus();
    offRender();
    offHook();
    closing.removeEventListener("abort", stop);
  };
  closing.addEventListener("abort", stop, { once: true });
}
