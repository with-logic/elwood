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
   * A physical write waits. Until `everReady`, which an adapter's readiness hook can also bring:
   * a blocking hold, or no input target seen yet. Operations that bypass the readiness queue
   * (`sendPrompt`, picker commands, `login`) would otherwise write onto a startup screen before
   * the composer, such as an update offer. That hold ends once: after any write has seen an
   * input target, later writes before readiness (the Enter after a paste, picker keys) do not
   * wait for it to show again. From the backstop's release until the CLI shows work or its
   * configured composer, a frame with a hold holds every write too (C-API-76).
   */
  readonly holdsWrites: (everReady: boolean) => boolean;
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
   * and (on resume) mark readiness on the first input target: a non-blocking configured
   * composer, or from the backstop's release a frame without a hold (C-API-76). */
  readonly observeReadinessFrame: (
    facts: ComposerReadyFacts,
    automationInputBlocking: boolean,
    frame: string,
    cols?: number,
  ) => void;
  /**
   * From the backstop, judge each settled frame once on the adapter's own facts: whether it takes
   * held input. The first frame without a hold does; until the CLI shows work or its configured
   * composer, so does the first frame without a hold after a blocking or refused one (C-API-76).
   */
  readonly releaseAtBackstop: BackstopRelease["judge"];
  /** After the release, a refused screen's block, held until a frame without a hold (C-API-76). */
  readonly blockedAfterRelease: BackstopRelease["blocked"];
  /** Raw caller input re-arms the backstop's release (C-API-76). */
  readonly callerInput: () => void;
  /** Unrecognized startup screens; without adapter evidence none is classified (C-ATTN-11). */
  readonly unrecognizedStartup: Omit<UnrecognizedStartupWatch, "deadlinePassed" | "end">;
  /**
   * Re-judge the current frame, since an idle CLI does not repaint: when the deadline passes,
   * when the backstop's release arms, when its late gate passes or caller input's re-arm ends,
   * and when the startup gate's `rereadFrame` asks (Codex's effort wait). The listener gets the
   * terminal's current settled frame when the gate can read one.
   */
  readonly setFrameRejudgeListener: (listener: (current?: SettledFrame) => void) => void;
};

/** A terminal's current settled frame, which a resize can have reflowed since it painted. */
export type SettledFrame = { readonly text: string; readonly cols: number };
