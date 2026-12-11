/** Shared timeout for input held off an unidentified native target (C-API-76). */
import { runContained } from "../../core/contained.ts";
import type { ControlQueue } from "../../core/control-queue/index.ts";
import type { Cancel } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import type { RecoveryComposer } from "../../core/input/paste-guard.ts";

import { settledLiveSnapshot } from "../../terminal/cursor.ts";
import type { ElwoodTerminal, TerminalSnapshot } from "../../terminal/headless.ts";
import type { SessionLifecycle } from "./lifecycle.ts";

type TargetObserver = (idle: boolean, dialog: boolean, working: boolean) => void;
const targets = new WeakMap<ElwoodTerminal, InputTargetHold>();
const warnAfterMs = 2 * 60_000;
const expireAfterMs = 10 * 60_000;

class InputTargetHold {
  frame: TerminalSnapshot | undefined;
  observeFrame?: TargetObserver;
  private unknown = true;
  private warned = false;
  private readonly pending = new Set<(held: boolean) => void>();

  private readonly warn: () => void;

  constructor(warn: () => void) {
    this.warn = warn;
  }

  observe(unknown: boolean): void {
    if (this.unknown === unknown) return;
    this.unknown = unknown;
    this.warned = false;
    for (const update of this.pending) update(unknown);
  }

  watch(cancel: Cancel | undefined, send: (cancel: Cancel) => Promise<void>): Promise<void> {
    const expiry = new AbortController();
    const error = elwoodError(
      "wait_timeout",
      "Queued input expired while waiting for a recognized composer.",
    );
    const signal = cancel ? AbortSignal.any([cancel.signal, expiry.signal]) : expiry.signal;
    let warning: ReturnType<typeof setTimeout> | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    const update = (held: boolean) => {
      clearTimeout(warning);
      clearTimeout(deadline);
      if (!held) return;
      warning = setTimeout(() => {
        if (this.warned) return;
        this.warned = true;
        runContained(this.warn);
      }, warnAfterMs);
      deadline = setTimeout(() => expiry.abort(error), expireAfterMs);
      warning.unref?.();
      deadline.unref?.();
    };
    this.pending.add(update);
    update(this.unknown);
    const cleanup = () => {
      this.pending.delete(update);
      if (this.pending.size === 0) this.warned = false;
      update(false);
    };
    const result = send({
      signal,
      error: () => (cancel && signal.reason !== error ? cancel.error() : error),
    });
    void result.then(cleanup, cleanup);
    return result;
  }
}

/** The frame observer and writer use the same session-owned composer evidence. */
export function bindInputTargetHold(
  session: SessionLifecycle,
  queue: ControlQueue,
  composer: () => RecoveryComposer,
  warn: () => void,
) {
  const target = new InputTargetHold(warn);
  queue.watchInputTarget = (cancel, send) => target.watch(cancel, send);
  targets.set(session.terminal, target);
  target.observeFrame = (idle, dialog, working) => {
    const native = composer();
    const live = session.status !== "starting";
    const shown =
      !dialog &&
      (idle ||
        (live &&
          (native.emptyFrame() !== undefined ||
            native.workingEmptyFrame?.() !== undefined ||
            native.stagedFrame?.() === true)));
    target.frame = shown ? settledLiveSnapshot(session.terminal) : undefined;
    target.observe(target.frame === undefined && !dialog && !working);
  };
}

export function nativeInputTargetShown(terminal: ElwoodTerminal): boolean {
  const target = targets.get(terminal)?.frame;
  return target !== undefined && settledLiveSnapshot(terminal) === target;
}

export function observeInputTarget(
  terminal: ElwoodTerminal,
  idle: boolean,
  dialog: boolean,
  working: boolean,
  automation: boolean,
): void {
  targets.get(terminal)?.observeFrame?.(idle, dialog || automation, working);
}
