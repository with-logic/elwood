/** Headless PTY rendering and input control (PRD §4.1, §5.3, §9). */
import xtermHeadless from "@xterm/headless";
import type { TerminalSize } from "../core/types.ts";
import { trackLaunchHandoff } from "../pty/launch-handoff.ts";
import type { PtyProcess } from "../pty/types.ts";
import { observedInputWriter } from "./forwarded-input.ts";
import { PtyOutput } from "./pty-output.ts";
import { type PtyRenderObserver, RenderCursor } from "./render-cursor.ts";
import { reportRenderFailed } from "./render-failure.ts";
import { RenderQueue } from "./render-queue.ts";
import { retainFinalScreen } from "./screen.ts";
import { type TerminalSnapshot, terminalSnapshot } from "./snapshot.ts";

export type { TerminalSnapshot } from "./snapshot.ts";
export type XtermTerminal = import("@xterm/headless").Terminal;
type InputWaiter = { readonly resolve: () => void; readonly reject: (error: unknown) => void };

export interface ElwoodTerminal {
  readonly xterm: XtermTerminal;
  readonly size: TerminalSize;
  /** Latest OSC 0/1/2 window title, or "" before any title is set. */
  readonly title: string;
  /** Renders host output without advancing native PTY progress. */
  writeOutput(data: string | Uint8Array): Promise<void>;
  sendInput(input: string | Uint8Array): Promise<void>;
  resize(size: TerminalSize): void;
  snapshot(): TerminalSnapshot;
  /** Waits for output, including new arrivals, and for the CLI's post-resize repaint window. Never rejects. */
  settled(): Promise<void>;
  /** True once any render has failed; no later snapshot can be vouched for. */
  readonly renderFailed: boolean;
  dispose(): void;
}

export function createHeadlessTerminal(
  size: TerminalSize,
  onInput: (input: string | Uint8Array) => void,
): ElwoodTerminal {
  return new HeadlessTerminal(size, onInput);
}

export function attachPtyTerminal(
  size: TerminalSize,
  pty: PtyProcess,
  onRendered: PtyRenderObserver,
): ElwoodTerminal {
  return HeadlessTerminal.fromPty(size, pty, onRendered);
}

class HeadlessTerminal implements ElwoodTerminal {
  readonly xterm: XtermTerminal;
  readonly #cursor: RenderCursor;
  private currentSize: TerminalSize;
  private readonly renders: RenderQueue;
  #ptyOutput?: PtyOutput;
  private readonly onInput: (input: string | Uint8Array) => void;
  private readonly inputWaiters: InputWaiter[] = [];
  private readonly disposers: Array<() => void> = [];
  private disposed = false;
  private currentTitle = "";

  static fromPty(size: TerminalSize, pty: PtyProcess, onRendered: PtyRenderObserver) {
    const terminal = new HeadlessTerminal(size, (input) => pty.write(input));
    const output = new PtyOutput((data, paintedResizeGeneration, printed) => {
      const notify = (freshPaint: boolean) => onRendered(data, terminal, freshPaint, printed);
      return terminal.#enqueueOutput(data, paintedResizeGeneration, notify);
    }, pty.flowControl);
    terminal.#ptyOutput = output;
    const handoff = trackLaunchHandoff(terminal.xterm, pty); // Never drawn: C-PTY-10
    terminal.#cursor.ptyRenderObserver = () => {
      const drawing = terminal.#cursor.ptyPending || terminal.xterm.modes.synchronizedOutputMode;
      if (!drawing || terminal.renderFailed) onRendered(undefined, terminal, false, false);
    };
    terminal.disposers.push(
      pty.onData((received) => {
        const data = handoff.strip(received);
        if (data.length > 0) terminal.#cursor.receivedPty();
        output.push(data, terminal.#cursor.repaint.generation);
      }),
      pty.onExit(() => output.releaseFlowControl()),
    );
    return terminal;
  }

  constructor(size: TerminalSize, onInput: (input: string | Uint8Array) => void) {
    this.currentSize = size;
    this.xterm = new xtermHeadless.Terminal({
      allowProposedApi: true,
      cols: size.cols,
      rows: size.rows,
    });
    this.onInput = observedInputWriter(this.xterm, onInput);
    this.#cursor = new RenderCursor(this.xterm, () => this.#ptyOutput);
    this.disposers.push(() => this.#cursor.dispose());
    this.renders = new RenderQueue(
      (data, done) => this.xterm.write(data, done),
      () => this.#ptyOutput?.flush(),
      () => {
        this.#cursor.nativeEvidence.invalidate();
        reportRenderFailed(this.xterm);
      },
      () => this.#cursor.repaint.whenResizeWindowEnds(),
    );
    this.xterm.onData((input) => this.forwardInput(input));
    this.xterm.onTitleChange((title) => {
      this.currentTitle = title;
    });
  }
  get size(): TerminalSize {
    return this.currentSize;
  }
  get title(): string {
    return this.currentTitle;
  }
  get renderFailed(): boolean {
    return this.renders.renderFailed;
  }
  writeOutput(data: string | Uint8Array): Promise<void> {
    return this.#enqueueOutput(data);
  }
  #enqueueOutput(
    data: string | Uint8Array,
    paintedResizeGeneration?: number,
    onPtyRendered?: (freshPaint: boolean) => void,
  ): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.#ptyOutput?.flush(); // keep a direct write ordered after PTY output already received
    const fromPty = onPtyRendered !== undefined;
    const revision = fromPty ? this.#cursor.queued() : this.#cursor.received();
    const arrival = this.#cursor.arrival;
    const drawnCols = fromPty ? this.#cursor.ptyReceiptCols : undefined; // a resize can follow
    const freshPaint = () => paintedResizeGeneration === this.#cursor.repaint.generation;
    const dispatch = () =>
      this.renders.enqueue(data, () => {
        this.#cursor.rendered({
          revision,
          arrival,
          drawnCols: freshPaint() ? drawnCols : undefined,
        });
        // Render listeners can resize synchronously before the adapter observes the frame.
        onPtyRendered?.(freshPaint());
      });
    return fromPty ? this.#cursor.nativeEvidence.withPtyOutputWrite(dispatch) : dispatch();
  }
  sendInput(input: string | Uint8Array): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("Terminal is disposed."));
    if (typeof input !== "string") return this.forwardBytes(input);
    return new Promise((resolve, reject) => {
      this.inputWaiters.push({ resolve, reject });
      this.xterm.input(input);
    });
  }
  resize(size: TerminalSize): void {
    this.currentSize = size;
    this.xterm.resize(size.cols, size.rows);
  }
  snapshot(): TerminalSnapshot {
    return terminalSnapshot(this.xterm, this.currentSize);
  }
  settled(): Promise<void> {
    return this.renders.settled();
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const hasUndrawnOutput = this.renders.hasUndrawnWrites || this.#ptyOutput?.hasStagedOutput;
    retainFinalScreen(this, hasUndrawnOutput === true);
    for (const dispose of this.disposers.splice(0)) dispose();
    this.#ptyOutput?.dispose();
    this.renders.dispose();
    this.xterm.dispose();
  }

  private forwardInput(input: string): void {
    const waiter = this.inputWaiters.shift();
    if (!waiter) {
      try {
        this.onInput(input);
      } catch {
        // Unsolicited xterm protocol replies have no caller promise to reject.
      }
      return;
    }
    try {
      this.onInput(input);
      waiter.resolve();
    } catch (error) {
      waiter.reject(error);
    }
  }

  private forwardBytes(input: Uint8Array): Promise<void> {
    try {
      this.onInput(input);
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
