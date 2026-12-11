/** Native staged-input, empty-frame and retry-authority contracts (PRD §5.3, C-API-56). */
import { ElwoodError } from "../errors.ts";
import type { CaptureModalEscape, EmptyComposerObserver } from "./clear-ack.ts";

/** Observe a paste and all its Enter attempts within their normal dispatch scopes. */
export type PasteDispatch = (
  data: string,
  dispatch: () => void | Promise<void>,
) => void | Promise<void>;

/** Evidence shared by the paste observer and the first physical Enter. */
export type PreparedPaste = {
  normalizedPromptDigest?: string;
  enteredFromOwningStop?: true;
};
export type BeforePasteEnter = (payload: string, prepared?: PreparedPaste) => void;

export type PasteEnterPhase = "first" | "recovery";
export type PasteEnter = {
  readonly phase: PasteEnterPhase;
  readonly guidance: boolean;
  readonly verify?: (phase: PasteEnterPhase) => void;
};

export type NativeDraftReader = {
  /** Only a first native echo before any hold can bind the ID of an opaque paste pill. */
  readonly observe: (
    allowInitialPillBinding: boolean,
  ) =>
    | { readonly blocked: true; readonly draft: "unknown" }
    | { readonly blocked: false; readonly draft: "same" | "changed" | "empty" | "unknown" };
  readonly captureDismissal: (input: string | Uint8Array) => (() => boolean) | undefined;
  readonly discardPayload: () => void;
};

/** A live draft refusal during detached recovery uses the existing recovery warning. */
export class PasteDraftVerificationError extends ElwoodError {
  constructor() {
    super("wait_timeout", "Could not verify the original staged paste before Enter.");
  }
}

export type PasteDraftLease = {
  readonly signal: AbortSignal;
  readonly verify: (phase: PasteEnterPhase) => void;
  readonly hold: () => void;
  readonly observationTimedOut: () => void;
  readonly dispose: () => void;
  readonly supersede: () => void;
  readonly cleared: () => boolean;
};

export type RecoveryCheck = { readonly revoked: () => boolean };

/** Adapter confirmation for a submitted paste and its recovery Enter. */
export type PasteConfirmation = {
  readonly observePaste: (
    forward: PasteDispatch,
    payload: string,
    guidance: boolean,
    prepared?: PreparedPaste,
  ) => PasteDispatch;
  readonly captureRecovery: (recoveryCheck: RecoveryCheck, guidance: boolean) => RecoveryCheck;
};

/** Native adapters prepare one staged-input predicate for each recovery sequence. */
export type RecoveryComposer = {
  readonly prepareStaged: (payload: string) => () => boolean;
  readonly emptyFrame: EmptyComposerObserver;
  /** Current native geometry of a staged composer, including during work. */
  readonly stagedFrame: () => boolean;
  readonly captureModalEscape?: CaptureModalEscape;
  readonly captureDraft?: (payload: string, hasOwnedStagedImages: boolean) => NativeDraftReader;
  /** Empty input while a turn runs, when `emptyFrame` cannot see it. */
  readonly workingEmptyFrame?: EmptyComposerObserver;
};

/** Adapter view of "the paste is still staged in the composer". */
export type PasteGuard = {
  /** Private completed-render notification; listeners are removed when awaited input settles. */
  readonly subscribeRender?: (listener: () => void) => () => void;
  /** Capture caller ownership before the initial Enter, never recovery retries. */
  readonly beforeEnter?: () => void;
  /** Route each paste Enter through one session ledger, including recovery and guidance. */
  readonly forwardPasteEnter?: (
    forward: () => void | Promise<void>,
    enter: PasteEnter,
  ) => void | Promise<void>;
  readonly captureDraft?: (payload: string) => PasteDraftLease | undefined;
  /** Captured immediately before Enter; true only after later received output is rendered. */
  readonly captureRenderProgress?: () => () => boolean;
  /** Capture before staging so native acceptance during the physical Enter can revoke later retries. */
  readonly captureRecovery?: (guidance: boolean) => RecoveryCheck;
  /** Warn that Elwood could not safely submit or recover a staged paste. */
  readonly onRecoveryFailure?: () => void;
  /** Reuse a token per completed empty frame; only a later frame gets a new identity. */
  readonly emptyFrame?: EmptyComposerObserver;
  /** Prompt association's other proof of empty input, while a turn runs (PRD §5.4, C-API-71). */
  readonly workingEmptyFrame?: EmptyComposerObserver;
  readonly observePaste?: (
    payload: string,
    empty: object | undefined,
    guidance?: boolean,
    prepared?: PreparedPaste,
  ) => PasteDispatch | undefined;
  readonly beforeCommand?: () => void;
  /**
   * True when the current input target is unsafe, including a blocking dialog
   * or an unrecognized composer. Recheck at the paste and Enter boundaries.
   */
  readonly blocked?: () => boolean;
} & (
  | Pick<RecoveryComposer, "prepareStaged">
  | {
      readonly snapshot: () => string;
      /** Legacy write-only guards receive the sanitized payload on each observation. */
      readonly staged: (screen: string, payload: string) => boolean;
    }
);
