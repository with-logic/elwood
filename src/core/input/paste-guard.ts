/** Native staged-input, empty-frame and retry-authority contracts (PRD §5.3, C-API-56). */
import type { ControlSubmitMode, PasteSubmitMode } from "../control-queue/traits.ts";
import type { RetainedPrompt } from "../delivery/retained-prompt.ts";
import type { CaptureModalEscape, EmptyComposerObserver } from "./clear-ack.ts";

/** Observe a paste and all its Enter attempts within their normal dispatch scopes. */
export type PasteDispatch = (
  data: string,
  dispatch: () => void | Promise<void>,
) => void | Promise<void>;

/** An adapter can retain the queue through acceptance after a physically submitted paste. */
export type PromptAcceptance = {
  /** A retained draft may recover only after its original send resolved. */
  readonly originalSendResolved?: () => boolean;
  /** Retire the native start warning for this physical Enter once its prompt is accepted. */
  onConfirmed?: (() => void) | undefined;
  confirmNative(): void;
  submitted(): void;
  accepted(signal: AbortSignal): Promise<boolean>;
};

export type ExplicitDraftPaint = {
  readonly stillVisible: () => boolean;
  cleared: () => boolean;
};

/** Evidence shared by the paste observer and the first physical submission key. */
export type PreparedPaste = {
  readonly hasInputTargetOverride?: true;
  acceptance?: PromptAcceptance;
  retainedPrompt?: RetainedPrompt | undefined;
  retryRetainedEnter?:
    | ((signal: AbortSignal, authorized: () => boolean, writing: () => void) => Promise<boolean>)
    | undefined;
  /** Called only for a verified match under the native turn active at this Enter. */
  onSharedTurn?: (turnId: string) => void;
  normalizedPromptDigest?: string;
  enteredFromOwningStop?: true;
  queue?: NativePromptQueue | undefined;
  queuedDraft?: true | undefined;
  queuedWriteStarted?: true;
  finishDraftTracking?: (() => void) | undefined;
  workingDraft?: WorkingDraft | undefined;
  recoveryDraftMarker?: string | undefined;
  attemptRecoveryEnter?:
    | ((signal: AbortSignal, authorized: () => boolean) => Promise<void>)
    | undefined;
  queuedRetry?: {
    readonly attempt: NonNullable<PreparedPaste["attemptRecoveryEnter"]>;
    readonly attemptRetained: NonNullable<PreparedPaste["attemptRecoveryEnter"]>;
    readonly reportFailure: () => void;
  };
  queuedDraftOwnerEnded?: Promise<void>;
};
export function preparePasteMode(mode: ControlSubmitMode): PreparedPaste {
  return mode === "forced_prompt" || mode === "unchecked_prompt"
    ? { hasInputTargetOverride: true }
    : {};
}
export type BeforePasteEnter = (payload: string, prepared?: PreparedPaste) => void;

/** A working draft keeps its Enter authority until the native composer clears. */
export type WorkingDraft = {
  /** A completed native repaint shows the staged input. */
  readonly staged: () => boolean;
  /** The bracketed paste was written and its first Enter is still pending. */
  awaitingEnter: boolean;
  /** A fresh native repaint shows empty input after that Enter. */
  consumed: boolean;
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
  readonly captureRecovery: (recoveryCheck: RecoveryCheck, mode: PasteSubmitMode) => RecoveryCheck;
};

export type NativePromptQueue = ExplicitDraftPaint & {
  readonly submissionKey: () => "\r" | "\t" | undefined;
  readonly matchesIdleDraft: () => boolean;
  /** Start just before the physical Tab and stop when its draft retires, even on failure. */
  readonly watchNativePending: () => {
    readonly revoked: () => boolean;
    readonly revokesRetainedRetry: () => boolean;
    readonly sawPanel: () => boolean;
    readonly stop: () => void;
  };
  submitted?: true;
  retainedAfterTimeout?: true;
  recoveryEnterAttempted?: true;
  noteCallerDiscard?: (input: string | Uint8Array, owner: AbortSignal) => void;
  recovery?: {
    readonly revoked: () => boolean;
    readonly key: () => "\r" | "\t" | undefined;
    readonly setRetainedWakeup: (wake: () => void) => void;
    readonly retainedRevoked: () => boolean;
    readonly retainedKey: () => "\r" | undefined;
  };
  onErased?: () => void;
  callerInput?: AbortSignal | undefined;
  readonly observeCallerDraft: () => void;
  readonly matchesEditedPrompt: (payload: string) => boolean;
};

/** Native composer evidence for initial writes, draft clearance, and recovery. */
export type NativeComposerInput = {
  /** Capture the rendered draft proof for recovery from a known idle composer. */
  readonly prepareIdleDraftProof?: (
    payload: string,
  ) => { readonly matches: () => boolean; readonly marker: string | undefined } | undefined;
  /** Capture a verified empty working composer just before the physical paste. */
  readonly queuePrompt?: (payload: string) => NativePromptQueue | undefined;
  /** Include native attachment chips only in the draft used for screen checks. */
  readonly draftText?: (payload: string) => string;
  readonly prepareStaged: (payload: string) => () => boolean;
  readonly emptyFrame: EmptyComposerObserver;
  /** Current native geometry of a staged composer, including during work. */
  readonly stagedFrame: () => boolean;
  /** Verified prompt chips, zero for empty input and undefined for an unknown composer. */
  readonly imageChipCount: () => number | undefined;
  /** Only ambiguous layouts require a text match. Other drafts use native geometry. */
  readonly stagedFrameWithPayload?: (payload: string) => boolean;
  /** Exact text or a separately authorized native summary for a fallback send. */
  readonly matchesVisibleDraft?: (payload: string, marker: string | undefined) => boolean;
  /** Native collapsed-paste display, which can alias distinct payloads. */
  readonly renderedPasteMarker?: (payload: string) => string | undefined;
  readonly captureModalEscape?: CaptureModalEscape;
  /** Empty input while a turn runs, when `emptyFrame` cannot see it. */
  readonly workingEmptyFrame?: EmptyComposerObserver;
  /** Capture the draft paint evidence required by a paste made during native work. */
  readonly prepareWorkingDraft?: (payload: string) => (() => boolean) | undefined;
};

/** Adapter view of "the paste is still staged in the composer". */
export type PasteGuard = Pick<
  NativeComposerInput,
  "draftText" | "queuePrompt" | "prepareIdleDraftProof"
> & {
  /** Private completed-render notification; listeners are removed when awaited input settles. */
  readonly subscribeRender?: (listener: () => void) => () => void;
  /** Capture caller ownership before the initial Enter, never recovery retries. */
  readonly beforeEnter?: () => void;
  /** Observe the submitting Enter only when the adapter forwards it to the terminal. */
  readonly forwardFirstEnter?: (
    forward: () => void | Promise<void>,
    guidance: boolean,
    prepared: PreparedPaste,
  ) => void | Promise<void>;
  /** Captured immediately before Enter; true only after later received output is rendered. */
  readonly captureRenderProgress?: () => () => boolean;
  /** Capture before staging so native acceptance during the physical Enter can revoke later retries. */
  readonly captureRecovery?: (mode: PasteSubmitMode) => RecoveryCheck;
  /** Report an unexpected failure after the submitting Enter has settled. */
  readonly onRecoveryFailure?: () => void;
  /** Reuse a token per completed empty frame; only a later frame gets a new identity. */
  readonly emptyFrame?: EmptyComposerObserver;
  /** Prompt association's other proof of empty input, while a turn runs (PRD §5.4, C-API-71). */
  readonly workingEmptyFrame?: EmptyComposerObserver;
  /** Start tracking a queued draft at the physical paste boundary. */
  readonly preparePaste?: (
    payload: string,
    mode: Exclude<ControlSubmitMode, "command">,
  ) => WorkingDraft | undefined;
  readonly observePaste?: (
    payload: string,
    empty: object | undefined,
    guidance?: boolean,
    prepared?: PreparedPaste,
  ) => PasteDispatch | undefined;
  readonly beforeCommand?: () => void;
  /** A successor paste may need stronger proof than Enter or recovery. */
  readonly blockedForPaste?: () => boolean;
  /** A pending working draft also blocks command text, before its separate picker Enter. */
  readonly blockedForCommand?: () => boolean;
  /**
   * True when the current input target is unsafe, including a blocking dialog
   * or an unrecognized composer. Recheck at the paste and Enter boundaries.
   */
  readonly blocked?: (ownedText?: string) => boolean;
} & (
    | Pick<NativeComposerInput, "prepareStaged">
    | {
        readonly snapshot: () => string;
        /** Legacy write-only guards receive the sanitized payload on each observation. */
        readonly staged: (screen: string, payload: string) => boolean;
      }
  );
