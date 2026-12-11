/** Adapter contracts for native model selection and confirmation (PRD §5.3, C-API-23/24). */
import type { ElwoodAgentKind } from "../activity/index.ts";
import type { ObservedTerminal } from "../input/abort.ts";
import type {
  AgentModelOption,
  ModelDialogAuthority,
  ModelDialogStage,
  ParsedModelPicker,
} from "./rows.ts";

export type ModelPickerIo = {
  /** Every key is written behind its received-output barrier (C-API-56). */
  readonly terminal: ObservedTerminal;
  readonly blocked?: () => boolean;
  readonly signal?: AbortSignal;
  readonly submit: (command: string, signal: AbortSignal) => Promise<void>;
};

/** Recheck the native result through the last reading that releases the input queue. */
export type ModelChangeConfirmation = {
  readonly label: string;
  readonly matches: (text: string) => boolean;
};

export type ModelPickerSpec = {
  readonly agent: ElwoodAgentKind;
  /** A native model-dialog shell can hold input before its rows finish; it is never written to. */
  readonly isCandidate: (text: string) => boolean;
  /**
   * Our picker's own window as far as it painted, hint row or not, vouched for as a parsed
   * window is (two model rows, or a counted marker). Only under the authority of the
   * transaction that opened it does failure cleanup give it the picker stage's Escape (C-API-55).
   */
  readonly isOwnPickerWindow: (text: string, authority: ModelDialogAuthority) => boolean;
  /** Positive native composer evidence for releasing a foreign-dialog hold. */
  readonly isClear: (text: string) => boolean;
  /**
   * Only that the picker's title is on screen: a transcript can print it, and a picker
   * still painting shows it over stale rows. It gates the `/model` open wait and may hold
   * input; it never ends a close wait (which reads only the bottom-most region) and never
   * authorizes a write.
   */
  readonly hasPickerHeader: (text: string) => boolean;
  /**
   * Positive evidence that the bottom-most dialog is the caller's own, which replaced
   * ours: Claude's `PreModelSwitch` hook confirmation. Elwood neither answers it nor keeps
   * it as a survivor; it is left for the caller (PRD §5.3).
   */
  readonly isCallerDialog: (text: string) => boolean;
  /**
   * The live, bottom-most model dialog: the only one Elwood may cancel or hold input on.
   * `authority` is REQUIRED and carries proof Elwood opened this dialog (see
   * `ModelDialogAuthority`); without it every frame is `undefined`, whatever it renders.
   * The parameter is not optional so a caller cannot reach recognition without first
   * saying, in the type system, on whose authority it is reading the screen.
   */
  readonly activeDialog: (
    text: string,
    authority: ModelDialogAuthority,
  ) => ModelDialogStage | undefined;
  readonly parse: (text: string) => ParsedModelPicker;
  readonly target?: (id: string) => (option: AgentModelOption) => boolean;
  /**
   * Completes listed rows from state the picker does not render, inside the operation's
   * queue slot and under its deadline/termination `signal`. Codex reads its configured
   * default and cached speed capabilities here (PRD §5.3, §5.11).
   */
  readonly enrichOptions?: (
    options: readonly AgentModelOption[],
    signal: AbortSignal,
  ) => Promise<readonly AgentModelOption[]>;
  readonly apply: (
    io: ModelPickerIo,
    timeoutMs: number,
    id: string,
    beforeOpen: string,
  ) => Promise<ModelChangeConfirmation>;
};
