/** Native staged-input, empty-frame and retry-authority contracts (PRD §5.3, C-API-56). */
import type { EmptyComposerObserver } from "./clear-ack.ts";

/** Observe a paste and all its Enter attempts within their normal dispatch scopes. */
export type PasteDispatch = (
  data: string,
  dispatch: () => void | Promise<void>,
) => void | Promise<void>;

/** Evidence shared by the paste observer and the first physical Enter. */
export type PreparedPaste = {
  normalizedPromptDigest?: string;
  /** At first Enter the originating callback, its captured native turn, and
   * its physical submission generation were still current. */
  enteredFromOwningStop?: true;
};
export type BeforePasteEnter = (payload: string, prepared?: PreparedPaste) => void;

export type PasteEnterOwner = {
  readonly enter: (
    normalizedPromptDigest: string,
    guidance: boolean,
    dispatch: () => void | Promise<void>,
    prepared?: PreparedPaste,
  ) => Promise<void>;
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
  /** Empty input while a turn runs, when `emptyFrame` cannot see it; read by association only. */
  readonly workingEmptyFrame?: EmptyComposerObserver;
};

/** Adapter view of "the paste is still staged in the composer". */
export type PasteGuard = {
  /** Private completed-render notification; listeners are removed when awaited input settles. */
  readonly subscribeRender?: (listener: () => void) => () => void;
  /** Capture caller ownership before the initial Enter, never recovery retries. */
  readonly beforeEnter?: () => void;
  /** Captured immediately before Enter; true only after later received output is rendered. */
  readonly captureRenderProgress?: () => () => boolean;
  /** Capture before staging so native acceptance during the physical Enter can revoke later retries. */
  readonly captureRecovery?: (guidance: boolean) => RecoveryCheck;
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
   * True when a human or automation-owned dialog is on screen. A dialog can
   * appear during the paste-settle window; sending the submitting Enter then
   * would confirm the dialog's highlighted option (e.g. approve a tool). The
   * Enter is therefore held while this is true and retried once it clears.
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
