/**
 * Reading the launch shell's handoff from a session's PTY output (PRD §4.2, §5.3, C-PTY-10,
 * C-API-76). Each reader of that output, its terminal and its startup output, removes its
 * launch's credential records and marker (`src/pty/launch-handoff.ts`), whole or split across
 * reads, before it reads anything, so neither they nor `terminal:data` see them. The terminal's
 * reader also records the handoff for readiness, once visible text follows the marker: control
 * sequences alone leave the startup files' screen. Each reader keeps the records, the test
 * of the CLI's credential values that masks them in the startup screen Elwood reports (PRD
 * §5.4, C-ATTN-06), and the count of values the launch meant to report, which tells it when one
 * is missing.
 */

import { hash } from "node:crypto";
import { type LaunchCredentialCheck, unreportedCredentials } from "../../core/activity/startup.ts";
import { isNonEmpty } from "../../core/non-empty.ts";
import { maxCredentialRecords } from "../../pty/credential-records.ts";
import { type LaunchMarking, registeredLaunchMarking } from "../../pty/launch-handoff.ts";
import type { PtyProcess } from "../../pty/types.ts";
import { PtyPaint } from "../pty-paint.ts";
import { type LaunchCredentialRecord, scanHandoff } from "./scan.ts";

/**
 * One reader's view of a PTY's output: its launch's records and marker removed, and the handoff
 * noted. A launch that ends before its marker can leave the last bytes of its output held, when
 * they began like a record or the marker; they are dropped. They are never a whole one, which the
 * clean shell writes at once.
 */
export class LaunchHandoffFilter {
  readonly #marking: LaunchMarking | undefined;
  readonly #credentialRecords: LaunchCredentialRecord[] = [];
  #expectedCredentialCount: number | undefined;
  readonly #handoff = new EventTarget();
  #handoffAtMs: number | undefined;
  #paintedAfterHandoff = false;
  #trackingPaint = true;
  // Every byte the reader passes on, so a string the startup files left open is still open at
  // the marker, as in the terminal; only paint after the marker counts.
  readonly #paint = new PtyPaint();
  // Until the marker, a chunk's end that could begin a record or the marker waits for the next.
  #carry = "";

  /** A PTY whose launch writes no marker, `undefined`, never hands off, and passes as is. */
  constructor(marking: LaunchMarking | undefined) {
    this.#marking = marking;
  }

  /**
   * The test of the credential values the launch reported, at most 64 (C-ATTN-06):
   * `unreportedCredentials` until it has reported as many as its count, which it never does when
   * a hash failed, a record was split, or it wrote no count; none for a PTY with no handoff, or
   * a launch that counted none.
   */
  credentialTest(): LaunchCredentialCheck {
    const marking = this.#marking;
    if (marking === undefined) return undefined;
    const records = this.#credentialRecords;
    if (this.#expectedCredentialCount !== records.length) return unreportedCredentials;
    const byteLengths = [...new Set(records.map(({ bytes }) => bytes))];
    if (!isNonEmpty(byteLengths)) return undefined;
    const { salt } = marking;
    const digests = new Set(records.map(({ digest }) => digest));
    return {
      byteLengths,
      matches: (candidate) => digests.has(hash("sha256", salt + candidate, "hex")),
    };
  }

  /** The marker arrived, and visible text after it: a frame drawn now shows the CLI's paint. */
  get paintedAfterHandoff(): boolean {
    return this.#paintedAfterHandoff;
  }

  /** Observe this launch's monotonic handoff time, including an already received marker. */
  observeHandoff(notify: (atMs: number) => void, signal: AbortSignal): void {
    if (this.#handoffAtMs === undefined)
      this.#handoff.addEventListener("handoff", () => notify(this.#handoffAtMs!), {
        once: true,
        signal,
      });
    else notify(this.#handoffAtMs);
  }

  /** Nothing reads the handoff's paint any more: stop reading output for it, for good. */
  stopTrackingPaint(): void {
    this.#trackingPaint = false;
  }

  /**
   * Strip the records and marker. At a clean parser boundary, a terminal reader can consume
   * the pre-marker bytes separately to start watching for modes only in the following output.
   */
  strip(data: string, onHandoff?: (preMarkerOutput: string) => void): string {
    const marking = this.#marking;
    if (this.#handoffAtMs !== undefined || marking === undefined) {
      this.#paintedAfterHandoff ||=
        this.#handoffAtMs !== undefined && this.#trackingPaint && this.#paint.observe(data);
      return data;
    }
    const scan = scanHandoff(marking, this.#carry + data);
    const records = this.#credentialRecords;
    records.push(...scan.credentialRecords.slice(0, maxCredentialRecords - records.length));
    this.#expectedCredentialCount = scan.expectedCredentialCount ?? this.#expectedCredentialCount;
    this.#carry = scan.held;
    if (this.#trackingPaint) this.#paint.observe(scan.output);
    if (scan.afterMarker === undefined) return scan.output;
    this.#handoffAtMs = performance.now();
    this.#handoff.dispatchEvent(new Event("handoff"));
    const split = this.#trackingPaint && this.#paint.atCommandBoundary && onHandoff;
    if (split) split(scan.output);
    if (this.#trackingPaint) this.#paintedAfterHandoff = this.#paint.observe(scan.afterMarker);
    return split ? scan.afterMarker : scan.output + scan.afterMarker;
  }
}

/** A filter for one reader of `pty`'s output; output no session PTY wrote passes as is. */
export function launchHandoffFilter(
  pty: Pick<PtyProcess, "onData"> | undefined,
): LaunchHandoffFilter {
  return new LaunchHandoffFilter(pty === undefined ? undefined : registeredLaunchMarking(pty));
}

/**
 * Elwood's headless terminal model, the `xterm` a session's terminal parses its PTY into and its
 * caller view shares: never a parent app's renderer.
 */
type HeadlessTerminalModel = object;
// Readiness reads the handoff from the terminal it binds, through its model.
const modelHandoffs = new WeakMap<HeadlessTerminalModel, LaunchHandoffFilter>();

/** The filter for the terminal whose model `terminalModel` parses `pty`'s output. */
export function trackLaunchHandoff(
  terminalModel: HeadlessTerminalModel,
  pty: PtyProcess,
): LaunchHandoffFilter {
  const filter = launchHandoffFilter(pty);
  modelHandoffs.set(terminalModel, filter);
  return filter;
}

/**
 * The PTY `terminalModel` parses handed off to the CLI and visible text followed its marker; a
 * model that parses no session PTY never does.
 */
export function paintedAfterLaunchHandoff(terminalModel: HeadlessTerminalModel): boolean {
  return modelHandoffs.get(terminalModel)?.paintedAfterHandoff === true;
}

/**
 * The test of the credential values of the launch whose PTY `terminalModel` parses (PRD §5.4,
 * C-ATTN-06), or `unreportedCredentials`; no model, or one that parses no session PTY, has none.
 */
export function launchCredentialTest(
  terminalModel: HeadlessTerminalModel | undefined,
): LaunchCredentialCheck {
  return terminalModel === undefined
    ? undefined
    : modelHandoffs.get(terminalModel)?.credentialTest();
}

/** Wake a startup waiter when this model's own launch hands off (C-API-80). */
export function observeLaunchHandoff(
  model: HeadlessTerminalModel,
  notify: (handoffAtMs: number) => void,
  signal: AbortSignal,
): void {
  modelHandoffs.get(model)?.observeHandoff(notify, signal);
}

/** Readiness no longer reads the handoff of the PTY `terminalModel` parses (C-API-76). */
export function stopLaunchPaintTracking(terminalModel: HeadlessTerminalModel): void {
  modelHandoffs.get(terminalModel)?.stopTrackingPaint();
}
