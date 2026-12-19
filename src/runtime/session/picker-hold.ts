/**
 * Holds input on a model dialog, whoever opened it, until positive composer clearance is
 * sustained across time-spaced readings (C-API-55).
 */

import { clearReadingGapMs, clearReadings } from "../../core/models/clearance.ts";
import type { ModelPickerSpec } from "../../core/models/picker.ts";

export class PickerHold {
  private held = false;
  private candidate: { text: string; spec: ModelPickerSpec; matches: boolean } | undefined;
  private clearStreak = 0;
  /** `performance.now()` of the last clear reading counted toward the streak. */
  private lastClearReadingAtMs = Number.NEGATIVE_INFINITY;

  /** Read the current hold without contributing a clearance observation (C-API-38). */
  get holdsInput(): boolean {
    return this.held;
  }

  /** Holds as if a dialog were seen, until the same sustained clearance releases it. */
  hold(): void {
    this.held = true;
    this.restart();
  }

  /**
   * Takes one reading of the latest completed frame. A dialog candidate holds. While held,
   * any reading that is not positively clear restarts the streak, and a clear one counts
   * only `clearReadingGapMs` after the last counted one: readings bunched into one instant,
   * or a burst of repaints, count once. Idle CLIs do not repaint, so the evidence is the
   * same completed frame read over time. The clock is monotonic, so a wall-clock
   * correction cannot stall a hold.
   */
  observe(text: string, spec: ModelPickerSpec): boolean {
    if (this.candidate?.text !== text || this.candidate.spec !== spec)
      this.candidate = { text, spec, matches: spec.isCandidate(text) };
    if (this.candidate.matches) this.hold();
    else if (this.held && !spec.isClear(text)) this.restart();
    else if (this.held && performance.now() - this.lastClearReadingAtMs >= clearReadingGapMs) {
      this.clearStreak += 1;
      this.lastClearReadingAtMs = performance.now();
      if (this.clearStreak >= clearReadings) this.held = false;
    }
    return this.held;
  }

  private restart(): void {
    this.clearStreak = 0;
    this.lastClearReadingAtMs = Number.NEGATIVE_INFINITY;
  }
}
