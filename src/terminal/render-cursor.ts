/** Track received, queued and drawn renders, cursor mode, cached frames and post-resize repaint.
 * Implements PRD §4.1, §5.3, C-TRUST-01, C-CODEX-26 and C-PTY-09. */
import type { Terminal } from "@xterm/headless";
import { runContained } from "../core/contained.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "./headless.ts";
import type { PtyOutput } from "./pty-output.ts";
import { NativeRenderEvidence, trackRenderMutations } from "./render-mutations.ts";
import { ResizeRepaint } from "./resize-repaint.ts";

const tracked = new WeakMap<Terminal, RenderCursor>();
export type RenderSource = "any" | "pty";
type CachedFrame = { readonly position: string; readonly frame: TerminalSnapshot };
type RenderedOutput = {
  readonly revision: number;
  readonly arrival: number;
  readonly drawnCols: number | undefined;
  readonly printArrival?: number | undefined;
};
/** `freshPaint` tracks current geometry. `printed` means this PTY batch contained visible
 * text outside terminal control sequences. A resize-window reread marks both false. */
export type PtyRenderObserver = (
  data: string | undefined,
  terminal: ElwoodTerminal,
  freshPaint: boolean,
  printed: boolean,
) => void;
/** DECTCEM: `CSI ? 25 h` shows the cursor and `CSI ? 25 l` hides it. */
const cursorVisibilityMode = 25;

/** The tracker of `terminal`'s renders, shared by every wrapper of that xterm. */
export function renderCursorOf(terminal: Terminal): RenderCursor | undefined {
  return tracked.get(terminal);
}

export class RenderCursor {
  private readonly listeners = new Set<() => void>();
  readonly nativeEvidence = new NativeRenderEvidence(() => this.arrival);
  readonly repaint: ResizeRepaint;
  /** Reads the screen at the repaint window's end, after the render listeners, with no new output. */
  ptyRenderObserver: (() => void) | undefined;
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }
  private receivedRevision = 0;
  private renderedRevision = -1;
  private queuedPtyRevision = -1; // Writes draw in order: the last PTY batch draws last.
  private arrivals = 0;
  private renderedArrivals = 0;
  private renderedPtyArrival = 0;
  private drawnCols: number;
  private receiptCols: number;
  private previousCols: number | undefined;
  private visible = true;
  private readonly handlers: readonly { dispose(): void }[];
  private readonly terminal: Terminal;
  private readonly ptyOutput: () => PtyOutput | undefined;
  private cachedFrame: CachedFrame | undefined;

  constructor(terminal: Terminal, ptyOutput: () => PtyOutput | undefined) {
    this.ptyOutput = ptyOutput;
    this.terminal = terminal;
    this.drawnCols = terminal.cols; // the CLI draws its first frame at the width it starts at
    this.receiptCols = terminal.cols;
    tracked.set(terminal, this);
    // The window's close travels a render's path: what waits on a settled frame reads again.
    this.repaint = new ResizeRepaint(() => {
      // The wake has no render promise to contain notification errors.
      for (const listener of this.listeners) runContained(listener);
      runContained(() => this.ptyRenderObserver?.());
    });
    const reset = () => {
      this.visible = true;
      return false;
    };
    const invalidate = () => {
      this.cachedFrame = undefined;
    };
    let currentCols = terminal.cols;
    this.handlers = [
      ...(["h", "l"] as const).map((final) =>
        terminal.parser.registerCsiHandler({ prefix: "?", final }, (params) => {
          if (params.includes(cursorVisibilityMode)) this.visible = final === "h";
          return false;
        }),
      ),
      terminal.parser.registerEscHandler({ final: "c" }, reset),
      terminal.parser.registerCsiHandler({ intermediates: "!", final: "p" }, reset),
      terminal.onResize(({ cols }) => {
        invalidate();
        if (cols !== currentCols) {
          this.previousCols = currentCols;
          currentCols = cols;
        }
        // Host output cannot establish native repaint evidence. A standalone terminal
        // treats its own output as its display, since it has no CLI attached.
        const painted = this.ptyOutput()?.hasPrintableOutput ?? this.arrivals > 0;
        if (painted) {
          this.nativeEvidence.invalidate("resize");
          this.repaint.restart();
        }
      }),
      {
        dispose: trackRenderMutations(terminal, invalidate, this.nativeEvidence),
      },
      this.repaint,
    ];
  }

  received(): number {
    this.arrivals += 1;
    return ++this.receivedRevision;
  }
  /** PTY output arrived, written for the terminal's width as it stands now. */
  receivedPty(): void {
    this.received();
    this.receiptCols = this.terminal.cols;
  }
  /** The width the PTY output received last was written for. */
  get ptyReceiptCols(): number {
    return this.receiptCols;
  }
  /** A staged PTY batch enters the render queue. This advances settlement, not arrivals. */
  queued(): number {
    this.queuedPtyRevision = ++this.receivedRevision;
    return this.queuedPtyRevision;
  }
  get arrival(): number {
    return this.arrivals;
  }
  /** Only a current native paint advances width or native progress after a resize. */
  rendered({ revision, arrival, drawnCols, printArrival }: RenderedOutput): void {
    this.renderedRevision = revision;
    this.renderedArrivals = arrival;
    if (drawnCols !== undefined) {
      this.nativeEvidence.paintedAtCurrentSize(printArrival);
      this.renderedPtyArrival = arrival;
      this.drawnCols = drawnCols;
    }
    this.cachedFrame = undefined;

    for (const listener of this.listeners) listener();
  }
  /** The width of the last native paint that was current when its render completed. */
  get ptyDrawnCols(): number {
    return this.drawnCols;
  }
  get colsBeforeResize(): number | undefined {
    return this.previousCols;
  }
  captureProgress(source: RenderSource): () => boolean {
    const before = this.arrivals;
    return () => (source === "pty" ? this.renderedPtyArrival : this.renderedArrivals) > before;
  }
  /** Settled once all received bytes are rendered and no resize window is pending. */
  get settled(): boolean {
    return (
      this.receivedRevision === this.renderedRevision &&
      !this.hasStagedOutput() &&
      !this.repaint.pending
    );
  }
  renderReceivedPty(): Promise<void> | undefined {
    return this.ptyOutput()?.renderReceived();
  }
  get ptyPending(): boolean {
    return this.hasStagedOutput() || this.renderedRevision < this.queuedPtyRevision;
  }
  private hasStagedOutput(): boolean {
    return this.ptyOutput()?.hasStagedOutput === true;
  }
  get parsedVisible(): boolean {
    return this.visible;
  }
  get settledVisible(): boolean {
    return this.visible && this.settled;
  }
  snapshot(capture: () => TerminalSnapshot): TerminalSnapshot {
    const buffer = this.terminal.buffer.active;
    const position = [
      this.terminal.cols,
      this.terminal.rows,
      buffer.cursorX,
      buffer.cursorY,
      buffer.baseY,
    ].join(":");
    const known = this.cachedFrame;
    if (known?.position === position) return known.frame;
    const frame = capture();
    this.cachedFrame = { position, frame };
    return frame;
  }
  dispose(): void {
    this.nativeEvidence.invalidate();
    tracked.delete(this.terminal);
    this.listeners.clear();
    for (const handler of this.handlers) handler.dispose();
  }
}
