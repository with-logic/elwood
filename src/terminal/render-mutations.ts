/** Track host terminal mutations that invalidate native dialog evidence (C-TRUST-01). */
import type { Terminal } from "@xterm/headless";

type InvalidationListener = () => void | Promise<void>;

export class NativeRenderEvidence {
  private readonly listeners = new Set<InvalidationListener>();
  private nextWriteFromPty = false;
  private valid = true;
  private evidenceGeneration = 0;
  private invalidatedArrivalSequence = -1;
  private printedArrivalSequence: number | undefined;
  private needsViewportErase = false;
  private pendingHostWrites = 0;
  private readonly arrivalSequence: () => number;

  constructor(arrivalSequence: () => number) {
    this.arrivalSequence = arrivalSequence;
  }

  /** Generation of a rendered, native viewport with printable PTY data received after the fence. */
  paintGenerationAfter(arrivalSequence: number): number | undefined {
    return this.printedArrivalSequence !== undefined &&
      this.printedArrivalSequence > arrivalSequence
      ? this.evidenceGeneration
      : undefined;
  }

  private frame: "native" | "reflowed" | "invalid" = "native";

  /** A startup frame can be judged again after the CLI repaints a resize (C-API-28). */
  get nativeAtCurrentSize(): boolean {
    return this.frame === "native";
  }

  /** Historical evidence stops at a host mutation or changed viewport. */
  captureViewportFence(): () => boolean {
    const generation = this.evidenceGeneration;
    return () => this.evidenceGeneration === generation;
  }

  paintedAtCurrentSize(printArrival: number | undefined): void {
    const hasFreshPrintablePaint =
      printArrival !== undefined && printArrival > this.invalidatedArrivalSequence;
    if (!this.needsViewportErase && hasFreshPrintablePaint)
      this.printedArrivalSequence = printArrival;
    if (this.frame === "reflowed") this.frame = "native";
  }

  get intact(): boolean {
    return this.valid;
  }

  subscribe(listener: InvalidationListener): () => void {
    if (!this.valid) return () => undefined;
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private fencePaint(): void {
    this.evidenceGeneration++;
    this.invalidatedArrivalSequence = this.arrivalSequence();
    this.printedArrivalSequence = undefined;
  }

  invalidate(reason?: "resize"): void {
    this.fencePaint();
    // Resizing a previously host-painted buffer can reflow its scrollback into the viewport.
    if (reason !== "resize" || this.frame === "invalid") this.needsViewportErase = true;
    if (this.frame !== "invalid") this.frame = reason === "resize" ? "reflowed" : "invalid";
    if (!this.valid) return;
    this.valid = false;
    for (const listener of this.listeners) {
      // Let the triggering mutation finish before observers can write again.
      void Promise.resolve()
        .then(() => {
          if (this.listeners.delete(listener)) return listener();
        })
        .catch(() => undefined);
    }
  }

  /** A one-use marker consumed by the synchronous xterm dispatch. */
  withPtyOutputWrite<T>(dispatch: () => T): T {
    this.nextWriteFromPty = true;
    try {
      return dispatch();
    } finally {
      this.nextWriteFromPty = false;
    }
  }

  /** Raw writes bypass the render queue. Their own ED2 must never authorize their following text. */
  beginWrite(): (() => void) | undefined {
    const host = !this.nextWriteFromPty;
    this.nextWriteFromPty = false;
    if (!host) return undefined;
    this.pendingHostWrites++;
    this.invalidate();
    return () => this.pendingHostWrites--;
  }

  viewportErased(): void {
    if (!this.pendingHostWrites) this.needsViewportErase = false;
  }

  /** Switching buffers can restore rows from before the native erase. */
  bufferChanged(): void {
    this.fencePaint();
    if (this.frame === "invalid") this.needsViewportErase = true;
  }
}

/** Raw xterm mutations bypass owned revisions and must invalidate cached rows. */
export function trackRenderMutations(
  terminal: Terminal,
  invalidate: () => void,
  evidence: NativeRenderEvidence,
): () => void {
  const erase = terminal.parser.registerCsiHandler({ final: "J" }, (params) => {
    if (params[0] === 2) evidence.viewportErased();
    return false;
  });
  const buffer = terminal.buffer.onBufferChange(() => evidence.bufferChanged());
  const restore: Array<() => void> = [() => erase.dispose(), () => buffer.dispose()];
  const writes: readonly ("write" | "writeln")[] = ["write", "writeln"];
  for (const method of writes) {
    const original = terminal[method];
    const write = original.bind(terminal);
    terminal[method] = (data, callback) => {
      // writeln can parse its first internal write synchronously after user input.
      invalidate();
      const finish = evidence.beginWrite();
      write(data, () => {
        finish?.();
        invalidate();
        callback?.();
      });
    };
    restore.push(() => {
      terminal[method] = original;
    });
  }
  for (const method of ["clear", "reset", "dispose"] as const) {
    const original = terminal[method];
    terminal[method] = () => {
      evidence.invalidate();
      original.call(terminal);
      invalidate();
    };
    restore.push(() => {
      terminal[method] = original;
    });
  }
  return () => {
    for (const method of restore) method();
  };
}
