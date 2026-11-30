/**
 * After Elwood resizes a terminal the CLI has painted, Elwood's own buffer can show the CLI's
 * screen cut short until the CLI repaints at the new size: losing rows drops the rows below
 * the cursor. So no frame is settled until that repaint has had time to land.
 * Implements PRD §5.3 and C-PTY-09.
 */

/**
 * How long after each resize that changes the size no frame is settled. Claude 2.1.332
 * repaints 8–12 ms after each resize, each one of a drag's too, so this leaves room for a
 * loaded machine. A drag keeps the window open until this long after its last resize.
 */
export const resizeRepaintMs = 300;

export class ResizeRepaint {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiters: (() => void)[] = [];
  private readonly ended: () => void;
  private changes = 0;
  private openedAtMs: number | undefined;
  private pausedMs = 0;
  private repaintDeadlineAtMs = 0;

  /** `ended` runs when a window closes, before the waiters it releases resume. */
  constructor(ended: () => void) {
    this.ended = ended;
  }

  /** Opens the window after a resize, or keeps a drag's open until this resize's repaint. */
  restart(): void {
    const now = performance.now();
    this.openedAtMs ??= now;
    this.repaintDeadlineAtMs = now + resizeRepaintMs;
    this.changes += 1;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.end(), resizeRepaintMs);
  }

  /** Elwood's own resize may still show the CLI's screen cut short. */
  get pending(): boolean {
    return this.timer !== undefined;
  }

  /** Changes even when a newer PTY frame takes the place of the synthetic wake. */
  get generation(): number {
    return this.changes;
  }

  /** The observation budget advances only outside a resize repaint window (C-API-56). */
  get activeTimeMs(): number {
    return (this.openedAtMs ?? performance.now()) - this.pausedMs;
  }

  /** Earliest expected end of this pause. A drag can extend it. */
  get remainingPauseMs(): number {
    return Math.max(0, this.repaintDeadlineAtMs - performance.now());
  }

  /**
   * Resolves once the CLI's repaint after Elwood's last resize has had time to land, or is
   * undefined when no repaint is pending.
   */
  whenResizeWindowEnds(): Promise<void> | undefined {
    if (!this.pending) return undefined;
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Releases every waiter: a disposed terminal has nothing left to repaint. */
  dispose(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.release();
  }

  private end(): void {
    this.timer = undefined;
    this.release();
    this.ended();
  }

  private release(): void {
    if (this.openedAtMs !== undefined) {
      this.pausedMs += performance.now() - this.openedAtMs;
      this.openedAtMs = undefined;
      this.repaintDeadlineAtMs = 0;
    }
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }
}
