/** Join native in-turn permission events and rendered attention into one episode (C-ATTN-01/02). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { blockingRuleIds } from "../../core/attention.ts";
import { NativePermissionRequests } from "../../core/native-permission.ts";
import {
  observeAttention,
  type RenderedObservers,
  withBlockingRules,
} from "../../core/rendered-observers.ts";
import type { ScreenFactReading } from "../../core/screen-facts.ts";
import type { SessionLifecycle } from "./lifecycle.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

type PermissionTarget = Pick<
  SessionLifecycle,
  "closing" | "inputBlocking" | "submitEvidence" | "status"
>;

export type SessionPermissionAttention = ReturnType<typeof createSessionPermissionAttention>;

export function createSessionPermissionAttention(
  agent: ElwoodAgentKind,
  nativeSessionId: () => string | undefined,
  events: SessionStatusEmitter,
  session: PermissionTarget,
) {
  const label = agent === "claude" ? "claude-permission-dialog" : "codex-approval-dialog";
  const requests = new NativePermissionRequests(nativeSessionId, changed);
  let observers: RenderedObservers | undefined;
  let currentScreen: ScreenFactReading | undefined;
  let native = false;
  let clearDrawnMenu: (() => boolean) | undefined;
  const off = events.on("activity", (event) => requests.observeActivity(event));
  session.closing.signal.addEventListener(
    "abort",
    () => {
      off();
      requests.reset();
    },
    { once: true },
  );

  /** A retained spinner or composer from before a hook cannot dismiss its request. */
  function observeScreen(reading: ScreenFactReading): ScreenFactReading {
    const { facts } = reading;
    const clearance = facts.working_visible || facts.composer_visible;
    // Partial redraws retain every preceding screen hold, including unrelated dialogs.
    if (facts.blocking_prompt_visible || clearance) currentScreen = reading;
    if (blockingRuleIds(reading).includes(label)) {
      clearDrawnMenu ??= requests.captureScreenOwner();
      return reading;
    }
    if (clearance && !facts.blocking_prompt_visible) {
      if (clearDrawnMenu?.()) native = false;
      clearDrawnMenu = undefined;
    }
    return native ? withBlockingRules(reading, [label]) : reading;
  }

  function changed(blocked: boolean, source: "hook" | "transcript", endedTurn = false): void {
    if (session.closing.signal.aborted || !observers) return;
    const reading = currentScreen ?? {
      facts: {
        blocking_prompt_visible: false,
        composer_visible: false,
        working_visible: false,
        interrupt_complete_visible: false,
        resume_loading_visible: false,
      },
      matched: [],
    };
    native = blocked;
    if (blocked) {
      session.inputBlocking = true;
      observeAttention(observers, withBlockingRules(reading, [label]), session, source);
    } else if (!reading.facts.blocking_prompt_visible) {
      session.inputBlocking = false;
      // A Stop hook has its own scan, submission and guidance checks before it can mark ready.
      const idle = endedTurn && source === "transcript";
      const facts = { ...reading.facts, composer_visible: idle, working_visible: !idle };
      observeAttention(observers, { facts, matched: [] }, session, source);
      if (endedTurn && source === "hook") session.submitEvidence("hook_turn_ended");
    }
  }
  return {
    requests,
    observeScreen,
    bind(active: RenderedObservers) {
      observers = active;
    },
  };
}
