/**
 * One frame's startup-screen reading: an unrecognized startup screen's block from the readiness
 * deadline (§5.4, C-ATTN-11), the backstop's release onto the first screen without a hold,
 * and a listed screen's block after that release (§5.3, C-API-76).
 */

import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { withBlockingRules } from "../../core/rendered-observers.ts";
import type { RenderedFrame, ScreenFactReading } from "../../core/screen-facts.ts";
import type { ReadinessGate } from "../readiness/gate.ts";

export type StartupScreenReading = {
  readonly reading: ScreenFactReading;
  /** This frame took the backstop's release, so it is the input target (C-API-76). */
  readonly releasedOnThisFrame: boolean;
};

/**
 * Classify `rendered` for the startup gate, and judge it, once, for the backstop's release. A
 * blocked frame carries `<agent>-unrecognized-startup`, or `pendingRuleIds` while it is blank
 * or still painting.
 */
export function observeStartupScreen(
  readiness: ReadinessGate,
  agent: ElwoodAgentKind,
  rendered: ScreenFactReading,
  automationInputBlocking: boolean,
  frame: RenderedFrame,
  pendingRuleIds: readonly string[],
): StartupScreenReading {
  const startup = readiness.unrecognizedStartup;
  startup.classify(rendered.facts, automationInputBlocking, frame);
  let releasedOnThisFrame = readiness.releaseAtBackstop(
    rendered.facts,
    automationInputBlocking,
    frame,
  );
  if (startup.releaseAtInputLoop(frame.text, frame.cols)) {
    readiness.protectInputLoopWrites();
    releasedOnThisFrame = true;
  }
  const blocked =
    (startup.blocking() || readiness.listedBlockAfterRelease()) &&
    !rendered.facts.blocking_prompt_visible;
  if (!blocked) return { reading: rendered, releasedOnThisFrame };
  const ruleIds = startup.framePending() ? pendingRuleIds : [`${agent}-unrecognized-startup`];
  return { reading: withBlockingRules(rendered, ruleIds), releasedOnThisFrame };
}
