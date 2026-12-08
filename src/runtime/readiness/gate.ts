/**
 * The initial-readiness gate's contract: the holds a session applies before its first readiness,
 * and the per-frame observations that feed them (PRD §5.3, §5.4, C-API-28, C-ATTN-11, C-ATTN-14).
 */
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { ComposerReadyFacts, InitialReady } from "./initial-ready.ts";
import type { UnrecognizedStartupWatch } from "./unrecognized-startup.ts";

/** The holds a session applies before its first readiness (C-API-28). */
export type InitialReadinessHold = {
  /**
   * Readiness evidence waits on a blocking hold (a recognized dialog, an unrecognized startup
   * screen's block, or startup automation), a screen on the startup denylist until a configured
   * composer follows it (C-ATTN-14), or, after the backstop, no configured composer.
   */
  readonly holdsReadiness: () => boolean;
  /**
   * A physical write waits: a blocking hold, or no configured composer seen yet. The session
   * consults it from launch until the first readiness, which an adapter's readiness hook can
   * also bring. Operations that bypass the readiness queue (`sendPrompt`, picker commands,
   * `login`) would otherwise write onto a startup screen before the composer, such as an update
   * offer. The release is one-shot: once any write has seen the configured composer the startup
   * screen is past, so later writes before readiness (the Enter after a paste, picker keys) do
   * not wait for the composer to look idle again.
   */
  readonly holdsWrites: () => boolean;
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
