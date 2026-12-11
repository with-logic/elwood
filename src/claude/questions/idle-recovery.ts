/** Recover a missing Claude question ending only after a continuously verified idle composer (PRD §5.10). */
import { questionIdleLimitSeconds } from "../../core/warnings/questions.ts";

export class ClaudeQuestionIdleRecovery {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly idle: () => boolean;
  private readonly expire: () => void;
  constructor(idle: () => boolean, expire: () => void) {
    this.idle = idle;
    this.expire = expire;
  }
  /** A live picker, working frame, new hook or shutdown invalidates earlier idle evidence. */
  cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  refresh(eligible: boolean): void {
    if (!(eligible && this.idle())) {
      this.cancel();
      return;
    }
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      if (this.idle()) this.expire();
    }, questionIdleLimitSeconds * 1000);
  }
}
