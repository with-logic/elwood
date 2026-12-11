/** Defer Stop, rendered end and dialog clearance while waiting for the matching rollout end (§5.8, §7A.3). */
import { runContained } from "../../core/contained.ts";
import { confirmNativeBoundary } from "../../core/simple/native-boundary.ts";
import { outsideStopInput } from "../../core/stop-input.ts";
import type { ElwoodSessionStatus } from "../../core/types.ts";

// Stop can precede task_complete. This fixed grace allows several default 250 ms polls
// to see the record while keeping hook-only readiness under a second.
const fallbackDelayMs = 750;

export class CodexTurnFallback {
  private timer: ReturnType<typeof setTimeout> | undefined;
  renderedTurnId: string | undefined;
  private deadline: number | undefined;

  cancel(): void {
    clearTimeout(this.timer);
    this.deadline = undefined;
    this.renderedTurnId = undefined;
  }

  defer(renderedTurnId: string | undefined, apply: () => void): void {
    // Repeated idle/Stop evidence may update the fallback without extending its grace.
    clearTimeout(this.timer);
    this.deadline ??= Date.now() + fallbackDelayMs;
    const remaining = Math.max(0, this.deadline - Date.now());
    this.renderedTurnId = renderedTurnId;
    this.timer = outsideStopInput(() => setTimeout(() => runContained(apply), remaining));
    this.timer.unref();
  }
}

export function confirmDeferredRender<T>(
  session: { readonly status: ElwoodSessionStatus },
  turnId: string | undefined,
  apply: () => T,
): T {
  try {
    return apply();
  } finally {
    // The watcher already spent this edge while rollout arbitration held running.
    if (turnId !== undefined && session.status === "ready")
      confirmNativeBoundary(session, { kind: "rendered", turnId });
  }
}
