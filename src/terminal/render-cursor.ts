/**
 * Tracks one headless terminal's renders: what has been received, queued and drawn, the
 * cursor mode the parsed output set, the width the CLI last drew at, and the frame cached for
 * the current render. Implements PRD §4.1, C-TRUST-01 and C-CODEX-26.
 */
import type { Terminal } from "@xterm/headless";
import type { TerminalSnapshot } from "./headless.ts";
import { NativeRenderEvidence, trackRenderMutations } from "./render-mutations.ts";

const tracked = new WeakMap<Terminal, RenderCursor>();
export type RenderSource = "any" | "pty";
type CachedFrame = { readonly position: string; readonly frame: TerminalSnapshot };
type RenderedOutput = {
  readonly revision: number;
  readonly arrival: number;
  readonly drawnCols: number | undefined;
};
/** DECTCEM: `CSI ? 25 h` shows the cursor and `CSI ? 25 l` hides it. */
const cursorVisibilityMode = 25;

/** The tracker of `terminal`'s renders, shared by every wrapper of that xterm. */
export function renderCursorOf(terminal: Terminal): RenderCursor | undefined {
  return tracked.get(terminal);
}

export class RenderCursor {
  private readonly listeners = new Set<() => void>();
  readonly nativeEvidence = new NativeRenderEvidence();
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
  private readonly hasStagedOutput: () => boolean;
  private cachedFrame: CachedFrame | undefined;

  constructor(terminal: Terminal, hasStagedOutput: () => boolean) {
    this.terminal = terminal;
    this.hasStagedOutput = hasStagedOutput;
    this.drawnCols = terminal.cols; // the CLI draws its first frame at the width it starts at
    this.receiptCols = terminal.cols;
    tracked.set(terminal, this);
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
        // Reflow can add apparent padding to clipped rows. A later PTY batch may
        // repaint only part of the viewport. After output arrives, a size change
        // may require handling the current startup dialog through the terminal.
        // A new session can establish native evidence again.
        if (this.arrivals > 0) this.nativeEvidence.invalidate();
      }),
      {
        dispose: trackRenderMutations(terminal, invalidate, () =>
          this.nativeEvidence.observeMutation(),
        ),
      },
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
  /** `drawnCols`, the width a PTY batch arrived at, marks it the CLI's; host output has none. */
  rendered({ revision, arrival, drawnCols }: RenderedOutput): void {
    this.renderedRevision = revision;
    this.renderedArrivals = arrival;
    if (drawnCols !== undefined) {
      this.renderedPtyArrival = arrival;
      this.drawnCols = drawnCols;
    }
    this.cachedFrame = undefined;
    for (const listener of this.listeners) listener();
  }
  /** The width the last PTY render's output arrived at: a later resize redraws no rows. */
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
  get settled(): boolean {
    return this.receivedRevision === this.renderedRevision && !this.hasStagedOutput();
  }
  get ptyPending(): boolean {
    return this.hasStagedOutput() || this.renderedRevision < this.queuedPtyRevision;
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
