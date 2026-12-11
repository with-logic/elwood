/** Recover a missing Claude question ending after continuous verified idle (PRD §5.10). */
import { questionIdleLimitSeconds } from "../../core/warnings/questions.ts";
import { settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { type RenderCursor, renderCursorOf } from "../../terminal/render-cursor.ts";

export class ClaudeQuestionIdleRecovery {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation: number | undefined;
  private readonly cursor: RenderCursor;
  private ignorePaintThrough: number;
  private readonly terminal: ElwoodTerminal;
  private readonly idle: (text: string) => boolean;
  private readonly expire: (stillIdle: () => boolean) => boolean;
  private readonly release: () => void;
  private releasing: "closing" | "awaiting_idle" | undefined;

  constructor(
    terminal: ElwoodTerminal,
    idle: (text: string) => boolean,
    expire: (stillIdle: () => boolean) => boolean,
    release: () => void,
  ) {
    this.terminal = terminal;
    // ClaudeSession constructs this against the tracked PTY terminal, before it can close.
    this.cursor = renderCursorOf(terminal.xterm)!;
    this.ignorePaintThrough = this.cursor.arrival;
    this.idle = idle;
    this.expire = expire;
    this.release = release;
  }

  /** A caller write, new hook or shutdown invalidates both the timer and the frame it trusted. */
  readonly invalidate = (): void => {
    this.ignorePaintThrough = this.cursor.arrival;
    this.cancel();
  };
  private cancel(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  /** Reentrant close observers can submit input before the new turn paints. */
  get holdsInput(): boolean {
    return this.releasing !== undefined;
  }
  private idleGeneration(): number | undefined {
    const generation = this.cursor.nativeEvidence.paintGenerationAfter(this.ignorePaintThrough);
    if (generation === undefined) return undefined;
    const frame = settledLiveSnapshot(this.terminal);
    return frame && this.idle(frame.text) ? generation : undefined;
  }
  private releaseIfIdle(): void {
    if (this.releasing === "awaiting_idle" && this.idleGeneration() !== undefined) {
      this.releasing = undefined;
      this.release();
    }
  }
  refresh(eligible: boolean): void {
    this.releaseIfIdle();
    const generation = eligible ? this.idleGeneration() : undefined;
    if (generation === undefined) {
      this.cancel();
      return;
    }
    if (generation !== this.generation) this.cancel();
    this.generation = generation;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const stillIdle = () => this.idleGeneration() === generation;
      if (!stillIdle()) return;
      this.releasing = "closing";
      this.releasing = this.expire(stillIdle) ? "awaiting_idle" : undefined;
      this.releaseIfIdle();
    }, questionIdleLimitSeconds * 1000);
  }
}
