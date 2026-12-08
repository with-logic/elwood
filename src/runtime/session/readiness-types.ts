/**
 * The shapes of a session's initial-readiness gate: the holds it applies before the first
 * readiness, and what a session's frame observer calls on it (PRD §5.3, C-API-28, C-API-76).
 */
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { BackstopRelease } from "../readiness/backstop-release.ts";
import type { ComposerReadyFacts, InitialReady } from "../readiness/initial-ready.ts";
import type { UnrecognizedStartupWatch } from "../readiness/unrecognized-startup.ts";

/** The holds a session applies before its first readiness (C-API-28). */
export type InitialReadinessHold = {
  /**
   * Readiness evidence waits on a blocking hold (a recognized dialog, an unrecognized startup
   * screen's block, or startup automation) or, after the backstop, no input target: the
   * configured composer, or from the backstop's release a frame without a hold (C-API-76).
   */
  readonly holdsReadiness: () => boolean;
  /**
   * A physical write waits: a blocking hold, or no input target seen yet. The session consults
   * it from launch until the first readiness, which an adapter's readiness hook can also bring.
   * Operations that bypass the readiness queue (`sendPrompt`, picker commands, `login`) would
   * otherwise write onto a startup screen before the composer, such as an update offer. The
   * write hold ends once: after any write has seen an input target, later writes before
   * readiness (the Enter after a paste, picker keys) do not wait for it to show again.
   */
  readonly holdsWrites: () => boolean;
  /** The cause a status decision brought by the backstop's release carries (C-API-76). */
  readonly statusCause: BackstopRelease["statusCause"];
};

export type ReadinessGate = InitialReadinessHold & {
  readonly ready: InitialReady;
  /** The session's terminal, bound before its PTY output can arrive (C-API-28). */
  readonly bindTerminal: (terminal: ElwoodTerminal) => void;
  readonly observeFrameHold: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: string,
    cols?: number,
  ) => void;
  /** Per rendered frame: update the blocking gate, reconcile a deferred or waiting mark,
   * and (on resume) mark readiness on the first non-blocking configured composer. */
  readonly observeReadinessFrame: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: string,
    cols?: number,
  ) => void;
  /**
   * From the backstop, whether this frame, judged on the adapter's own facts, takes held input:
   * true once, on the first frame without a recognized hold, which consumes the release
   * (C-API-76).
   */
  readonly releaseAtBackstop: BackstopRelease["tryRelease"];
  /** After the release, a refused screen until the CLI confirms it took input (C-API-76). */
  readonly refusedAfterRelease: BackstopRelease["refusedAfterRelease"];
  /** Raw caller input re-arms the backstop's release (C-API-76). */
  readonly callerInput: () => void;
  /** Unrecognized startup screens; without adapter evidence none is classified (C-ATTN-11). */
  readonly unrecognizedStartup: Omit<UnrecognizedStartupWatch, "deadlinePassed" | "end">;
  /**
   * Re-read the current frame when the deadline passes, and when the startup gate's
   * `rereadFrame` asks (Codex's effort wait): an idle CLI does not repaint. The listener gets
   * the terminal's current settled frame when the gate can read one.
   */
  readonly setDeadlineListener: (listener: (current?: SettledFrame) => void) => void;
};

/** A terminal's current settled frame, which a resize can have reflowed since it painted. */
export type SettledFrame = { readonly text: string; readonly cols: number };
