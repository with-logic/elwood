/**
 * Which warnings a real-CLI test counts as its run's own (PRD §9.2, C-LIFE-15): a CLI newer than
 * its newest verified version adds `agent_version_newer_than_verified` at launch, so a test that
 * expects no warnings leaves it out.
 */
import type { ElwoodWarningEvent } from "../../src/index.ts";

/** Whether a warning is about the run rather than the installed CLI's release. */
export function isRunWarning(code: ElwoodWarningEvent["code"]): boolean {
  return code !== "agent_version_newer_than_verified";
}
