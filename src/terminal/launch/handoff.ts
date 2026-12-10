/**
 * Reading the launch shell's handoff from a session's PTY output (PRD §4.2, §5.3, C-PTY-10,
 * C-API-76). Each reader of that output, its terminal and its startup output, removes its
 * launch's credential records and marker (`src/pty/launch-handoff.ts`), whole or split across
 * reads, before it reads anything, so neither they nor `terminal:data` see them. The terminal's
 * reader also records the handoff for readiness, once visible text follows the marker: control
 * sequences alone leave the startup files' screen. Each reader keeps the records, the test
 * of the CLI's credential values that masks them in the startup screen Elwood reports (PRD
 * §5.4, C-ATTN-06).
 */
import { hash } from "node:crypto";
import type { CredentialTest } from "../../core/activity/credential-mask.ts";
import { maxCredentialRecords } from "../../pty/credential-records.ts";
import { type LaunchMarking, registeredLaunchMarking } from "../../pty/launch-handoff.ts";
import type { PtyProcess } from "../../pty/types.ts";
import { PtyPaint } from "../pty-paint.ts";
import { type LaunchCredential, scanHandoff } from "./scan.ts";

/**
 * One reader's view of a PTY's output: its launch's records and marker removed, and the handoff
 * noted. A launch that ends before its marker can leave the last bytes of its output held, when
 * they began like a record or the marker; they are dropped. They are never a whole one, which the
 * clean shell writes at once.
 */
export class LaunchHandoffFilter {
  readonly #marking: LaunchMarking | undefined;
  readonly #credentials: LaunchCredential[] = [];
  #markerSeen = false;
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
   * The test of the credential values the launch reported, at most 64 (C-ATTN-06); none before
   * their records, or when it reported none.
   */
  credentialTest(): CredentialTest | undefined {
    const credentials = this.#credentials;
    const marking = this.#marking;
    if (marking === undefined || credentials.length === 0) return undefined;
    const { salt } = marking;
    const digests = new Set(credentials.map(({ digest }) => digest));
    return {
      byteLengths: [...new Set(credentials.map(({ bytes }) => bytes))],
      matches: (candidate) => digests.has(hash("sha256", salt + candidate, "hex")),
    };
  }

  /** The marker arrived, and visible text after it: a frame drawn now shows the CLI's paint. */
  get paintedAfterHandoff(): boolean {
    return this.#paintedAfterHandoff;
  }

  /** Nothing reads the handoff's paint any more: stop reading output for it, for good. */
  stopTrackingPaint(): void {
    this.#trackingPaint = false;
  }

  /** `data` without the records and the marker; output before the marker is the startup files'. */
  strip(data: string): string {
    const marking = this.#marking;
    if (this.#markerSeen || marking === undefined) {
      this.#paintedAfterHandoff ||=
        this.#markerSeen && this.#trackingPaint && this.#paint.observe(data);
      return data;
    }
    const scan = scanHandoff(marking, this.#carry + data);
    this.#credentials.push(
      ...scan.credentials.slice(0, maxCredentialRecords - this.#credentials.length),
    );
    this.#carry = scan.held;
    if (this.#trackingPaint) this.#paint.observe(scan.output);
    if (scan.afterMarker === undefined) return scan.output;
    this.#markerSeen = true;
    if (this.#trackingPaint) this.#paintedAfterHandoff = this.#paint.observe(scan.afterMarker);
    return scan.output + scan.afterMarker;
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
 * C-ATTN-06); no model, or one that parses no session PTY, has none.
 */
export function launchCredentialTest(
  terminalModel: HeadlessTerminalModel | undefined,
): CredentialTest | undefined {
  return terminalModel === undefined
    ? undefined
    : modelHandoffs.get(terminalModel)?.credentialTest();
}

/** Readiness no longer reads the handoff of the PTY `terminalModel` parses (C-API-76). */
export function stopLaunchPaintTracking(terminalModel: HeadlessTerminalModel): void {
  modelHandoffs.get(terminalModel)?.stopTrackingPaint();
}
