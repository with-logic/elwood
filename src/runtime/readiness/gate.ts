/**
 * The initial-readiness gate's contract: the holds a session applies before its first readiness,
 * and the per-frame observations that feed them (PRD §5.3, §5.4, C-API-28, C-API-76, C-ATTN-11,
 * C-ATTN-14).
 */
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { BackstopRelease } from "./backstop-release.ts";
import type { ComposerReadyFacts, InitialReady } from "./initial-ready.ts";
import type { WatchInputTarget } from "./input-target-timeout.ts";
import type { UnrecognizedStartupWatch } from "./unrecognized-startup.ts";

/** The holds a session applies before its first readiness (C-API-28). */
export type InitialReadinessHold = {
  readonly watchInputTarget?: WatchInputTarget | undefined;
  /**
   * Readiness evidence waits on a blocking hold (a recognized dialog, an unrecognized startup
   * screen's block, or startup automation), a screen on the startup denylist until a configured
   * composer follows it (C-ATTN-14), or, after the backstop, no input target: the configured
   * composer, or from the backstop's release a frame without a hold (C-API-76).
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
  /** The cause a status decision the release brings carries, also after readiness (C-API-76). */
  readonly statusCause: BackstopRelease["statusCause"];
  /** The backstop's release owns the screen: input written now went to an unrecognized one. */
  readonly releaseOwnsFrame: BackstopRelease["ownsFrame"];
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
  /** Per frame: whether its answered trust hold has gone, leaving no recognized dialog (C-API-76). */
  readonly observeAnsweredTrustHoldGone: (gone: (() => boolean) | undefined) => void;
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
   * composer, so does the first frame without a hold after a blocking or listed one (C-API-76).
   */
  readonly releaseAtBackstop: BackstopRelease["judge"];
  /** After the release, a listed screen's block, held until a frame without a hold (C-API-76). */
  readonly listedBlockAfterRelease: BackstopRelease["blocked"];
  /**
   * The backstop fell, no re-arm by raw caller input or `answerDialog` is pending, and readiness
   * has not ended the release: an answered trust prompt that left the screen holds nothing.
   */
  readonly releaseArmed: () => boolean;
  /** The backstop's release brought readiness: its later frames are still judged (C-API-76). */
  readonly hasReleasedAtBackstop: () => boolean;
  /** Raw caller input, or a host's `answerDialog` call, re-arms the backstop's release (C-API-76). */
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
