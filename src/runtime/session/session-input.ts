/**
 * One session's input ownership: caller keys reach the terminal through `caller`, and
 * Elwood's operations write through `automated`. Startup responders write through their
 * own guarded writers, whose sends run inside `withAutomatedInput`, the same scope.
 * Raw caller input aborts `signal()`, which revokes the automation holding the terminal at
 * that moment: picker operations (C-API-55), composer cleanup, and native question answers.
 * Listeners registered with `onCallerInput` hear of it too, which hands the session's
 * startup prompts to the caller (C-TRUST-01, C-CODEX-12).
 */
import type { CaptureModalEscape, EmptyComposerObserver } from "../../core/input/clear-ack.ts";
import { ComposerCleanup } from "../../core/input/composer-cleanup.ts";
import { callerInputIntervention } from "../../core/models/intervention.ts";
import { cachedLiveSnapshot, captureRenderProgress } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

type AutomatedWork = () => Promise<void>;
const automationScopes = new WeakMap<
  ElwoodTerminal["xterm"],
  (work: AutomatedWork) => Promise<void>
>();

/** Keyed by the session's xterm, which every terminal view of that session shares. */
const callerInputListeners = new WeakMap<object, Set<() => void>>();
/** Each session's composer owner, keyed the same way. */
const composerOwners = new WeakMap<object, ComposerCleanup>();

/** Dialog clearance protects a paste and its retained modal Escape reservation. */
export function stagedInputPending(terminal: { readonly xterm: object }): boolean {
  return composerOwners.get(terminal.xterm)?.hasStagedInput === true;
}
/** Claude's delayed interrupt retry respects drafts awaiting consumption or deferred cleanup. */
export function composerHoldsInput(terminal: { readonly xterm: object }): boolean {
  return composerOwners.get(terminal.xterm)?.holdsInput === true;
}
/** The text of that staged input, which the CLI echoes in its composer until it is submitted. */
export function stagedInputText(terminal: { readonly xterm: object }): string | undefined {
  return composerOwners.get(terminal.xterm)?.unsubmittedText;
}

/**
 * Run `listener` whenever caller input revokes automation in this terminal's session,
 * until the returned function unsubscribes it.
 */
export function onCallerInput(
  terminal: { readonly xterm: object },
  listener: () => void,
): () => void {
  const listeners = callerInputListeners.get(terminal.xterm);
  listeners?.add(listener);
  return () => {
    listeners?.delete(listener);
  };
}

/** Keyed the same way: what a host's `answerDialog` call re-arms (C-API-76). */
const dialogAnswerListeners = new WeakMap<object, () => void>();

/**
 * A host called `answerDialog`, answered or refused: the backstop's release waits a full backstop
 * after the call. Adapters note it before they check or write the answer.
 */
export function noteHostAnswerDialogCall(terminal: { readonly xterm: object }): void {
  dialogAnswerListeners.get(terminal.xterm)?.();
}
/** Run `listener` on each of this session's `answerDialog` calls, whatever their outcome. */
export function onHostAnswerDialogCall(terminal: { readonly xterm: object }, listener: () => void) {
  dialogAnswerListeners.set(terminal.xterm, listener);
}

/** Keyed the same way: what a host's accepted workspace trust answer reaches (C-API-76). */
const trustAcceptanceListeners = new WeakMap<object, () => void>();

/**
 * A host's `answerDialog()` call wrote its affirmative trust choice, so the prompt is answered.
 * A choice that declines trust answers nothing: the person did not trust the folder.
 */
export function noteHostTrustAcceptance(terminal: { readonly xterm: object }): void {
  trustAcceptanceListeners.get(terminal.xterm)?.();
}
/** Run `listener` when this session's host accepts workspace trust through `answerDialog()`. */
export function onHostTrustAcceptance(terminal: { readonly xterm: object }, listener: () => void) {
  trustAcceptanceListeners.set(terminal.xterm, listener);
}

/** Preserve the same ownership scope for startup writers that retain their own input policy. */
export function withAutomatedInput(terminal: ElwoodTerminal, work: AutomatedWork): Promise<void> {
  return automationScopes.get(terminal.xterm)?.(work) ?? work();
}

export class SessionInputOwnership {
  readonly caller: ElwoodTerminal;
  readonly automated: ElwoodTerminal;
  private current = new AbortController();

  constructor(inner: ElwoodTerminal) {
    let origin: "automation" | "caller" | undefined;
    const listeners = new Set<() => void>();
    callerInputListeners.set(inner.xterm, listeners);
    // Runs before the caller's keys are written: picker operations and the startup
    // answers registered through onCallerInput stop, so none of their writes follow them.
    const revoke = (data: string | Uint8Array) => {
      const previous = this.current;
      this.current = new AbortController();
      composerOwners.get(inner.xterm)?.noteCallerInput(data, this.current.signal);
      previous.abort(callerInputIntervention());
      for (const listener of listeners) listener();
    };
    // onData also carries parser-generated protocol replies; only input invocations
    // represent caller keys. Native startup queries must not revoke draft ownership.
    const input = inner.xterm.input.bind(inner.xterm);
    inner.xterm.input = (data, wasUserInput) => {
      // Each write consumes the automation marker while xterm runs it, so input that an
      // `onData` listener sends from inside an automated write is the caller's and revokes.
      const writing = origin;
      origin = undefined;
      try {
        if (writing === undefined) revoke(data);
        // Suppress xterm's scroll to live when automation runs with scrollback selected.
        const buffer = inner.xterm.buffer.active;
        const preserveSelectedViewport =
          writing === "automation" && buffer.viewportY !== buffer.baseY;
        input(data, preserveSelectedViewport ? false : wasUserInput);
      } finally {
        origin = writing;
      }
    };
    const writeAs = (writing: "automation" | "caller", work: AutomatedWork) => {
      const prior = origin;
      origin = writing;
      try {
        return work();
      } finally {
        origin = prior;
      }
    };
    const automate = (work: AutomatedWork) => writeAs("automation", work);
    automationScopes.set(inner.xterm, automate);
    const send = (input: string | Uint8Array) => automate(() => inner.sendInput(input));
    this.automated = view(inner, send, () => cachedLiveSnapshot(inner));
    this.caller = view(inner, (input) => {
      revoke(input);
      return writeAs("caller", () => inner.sendInput(input));
    });
  }

  composerCleanup(
    blocked: () => boolean,
    closing: AbortSignal,
    observeEmpty: EmptyComposerObserver,
    onCleared?: () => void,
    writeBlocked: (text?: string) => boolean = blocked,
    captureModalEscape?: CaptureModalEscape,
  ): ComposerCleanup["run"] {
    const cleanup = new ComposerCleanup(
      this.automated,
      blocked,
      closing,
      () => this.signal(),
      observeEmpty,
      () => captureRenderProgress(this.automated, "pty"),
      onCleared,
      writeBlocked,
      captureModalEscape,
    );
    composerOwners.set(this.automated.xterm, cleanup);
    return (work, signal) => cleanup.run(work, signal);
  }

  signal(): AbortSignal {
    return this.current.signal;
  }
}

function view(
  inner: ElwoodTerminal,
  sendInput: ElwoodTerminal["sendInput"],
  snapshot = () => inner.snapshot(),
): ElwoodTerminal {
  return {
    get xterm() {
      return inner.xterm;
    },
    get size() {
      return inner.size;
    },
    get title() {
      return inner.title;
    },
    get renderFailed() {
      return inner.renderFailed;
    },
    writeOutput: (data) => inner.writeOutput(data),
    sendInput,
    resize: (size) => inner.resize(size),
    snapshot,
    settled: () => inner.settled(),
    dispose: () => inner.dispose(),
  };
}
