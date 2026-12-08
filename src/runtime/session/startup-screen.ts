/**
 * One frame's startup-screen reading: an unrecognized startup screen's block from the readiness
 * deadline (§5.4, C-ATTN-11), the backstop's release onto the first screen without a hold,
 * and a refused screen's block after that release (§5.3, C-API-76).
 */

import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { withBlockingRules } from "../../core/rendered-observers.ts";
import type { RenderedFrame, ScreenFactReading } from "../../core/screen-facts.ts";
import type { ReadinessGate } from "./readiness-types.ts";

export type StartupScreenReading = {
  readonly reading: ScreenFactReading;
  /** This frame took the backstop's release, so it is the input target (C-API-76). */
  readonly releasedAtBackstop: boolean;
};

/**
 * Classify `rendered` for the startup gate. A blocked frame carries
 * `<agent>-unrecognized-startup`, or `pendingRuleIds` while it is blank or still painting.
 */
export function readStartupScreen(
  readiness: ReadinessGate,
  agent: ElwoodAgentKind,
  rendered: ScreenFactReading,
  automationInputBlocking: boolean,
  frame: RenderedFrame,
  pendingRuleIds: readonly string[],
): StartupScreenReading {
  const startup = readiness.unrecognizedStartup;
  startup.classify(rendered.facts, automationInputBlocking, frame);
  const releasedAtBackstop = readiness.releaseAtBackstop(
    rendered.facts,
    automationInputBlocking,
    frame,
  );
  const blocked =
    (startup.blocking() || readiness.blockedAfterRelease()) &&
    !rendered.facts.blocking_prompt_visible;
  if (!blocked) return { reading: rendered, releasedAtBackstop };
  const ruleIds = startup.framePending() ? pendingRuleIds : [`${agent}-unrecognized-startup`];
  return { reading: withBlockingRules(rendered, ruleIds), releasedAtBackstop };
}
