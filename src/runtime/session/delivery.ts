/** Opens a delivery receipt for each low-level send that carries a caller ID (PRD §5.4, C-API-73). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import type { TextSubmissionKind } from "../../core/control-queue/traits.ts";
import { DeliveryReceipt } from "../../core/delivery/receipt.ts";
import type { ElwoodDeliveryOutcome } from "../../core/delivery/types.ts";
import { elwoodError } from "../../core/errors.ts";
import type { CodexSendPromptOptions, SendOptions } from "../../core/images/types.ts";
import type { BeforePasteEnter } from "../../core/input/paste-guard.ts";
import { readSendId } from "../../core/input/send-id.ts";
import { isInSessionStopInput } from "../../core/stop-input.ts";
import type { TerminalReplayBuffer } from "../../core/terminal-replay.ts";
import { deliveryObserverFailedWarning } from "../../core/warnings/delivery.ts";
import { createOnceWhileLiveReporter } from "../../core/warnings/session.ts";
import type { PtyProcess } from "../../pty/types.ts";
import type { PersistedLoopDefinition } from "../../state/loop-store.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import type { SessionRecord } from "../../state/store.ts";
import { QuestionSessionBase } from "./questions.ts";
import type { SessionInputOwnership } from "./session-input.ts";
import type { SessionStatusEmitter } from "./status-wiring.ts";

export type DeliveryOptions = SendOptions & Pick<CodexSendPromptOptions, "onRetainedDraftBlocked">;

/** Only a valid send ID publishes an event. Explicit prompts can also use a private receipt. */
type SendDelivery = {
  readonly follow: (sent: Promise<void>) => Promise<void>;
  readonly capture: (beforeEnter: BeforePasteEnter | undefined) => BeforePasteEnter | undefined;
} & (
  | { readonly sendId?: never; readonly receipt?: never }
  | {
      readonly sendId: string | undefined;
      readonly receipt: DeliveryReceipt | undefined;
    }
);

type QueuedReceipt = DeliveryReceipt & {
  capture(before: BeforePasteEnter | undefined): BeforePasteEnter;
};

function captureRetainedPrompt(
  receipt: DeliveryReceipt,
  blocked: NonNullable<CodexSendPromptOptions["onRetainedDraftBlocked"]>,
  reportFailure: () => void,
  markActive: () => void,
  before?: BeforePasteEnter,
): BeforePasteEnter {
  const accepted = new AbortController();
  let submittedAt: number | undefined;
  return (payload, prepared) => {
    if (prepared) {
      prepared.retainedPrompt = {
        accepted: accepted.signal,
        markSubmitted: () => {
          submittedAt ??= Date.now();
          markActive();
        },
        canConfirmFromRollout: (recordedAt) =>
          submittedAt !== undefined && recordedAt >= submittedAt && !accepted.signal.aborted,
        confirm: (turnId) => {
          accepted.abort();
          receipt.settle({ outcome: "delivered", turnId });
        },
        blocked: (reason) => {
          void Promise.resolve()
            .then(() => blocked(reason))
            .catch(reportFailure);
        },
      };
    }
    before?.(payload, prepared);
  };
}

/** Sends that need neither queue confirmation nor a public event keep their original promise. */
const unfollowed = (sent: Promise<void>) => sent;

const explicitPromptKinds: Readonly<Record<TextSubmissionKind, boolean>> = {
  prompt: true,
  forced_prompt: true,
  unchecked_prompt: true,
  message: false,
  raw_message: false,
  guidance: false,
};

/**
 * The session layer that keeps what a receipt names and where it is published: the session's
 * own event emitter, which also carries its status events.
 */
export abstract class DeliverySessionBase extends QuestionSessionBase {
  private readonly deliveries: SessionStatusEmitter;
  private readonly agentKind: ElwoodAgentKind;
  private readonly reportDeliveryFailure: () => void;
  private activeRetained: object | undefined;

  protected constructor(
    agent: ElwoodAgentKind,
    record: SessionRecord,
    stateDir: string,
    runtime: SessionRuntime,
    pty: PtyProcess,
    input: SessionInputOwnership,
    events: SessionStatusEmitter,
    replay: TerminalReplayBuffer,
    loops: readonly PersistedLoopDefinition[],
  ) {
    super(agent, record, stateDir, runtime, pty, input, events, replay, loops);
    this.deliveries = events;
    this.agentKind = agent;
    this.reportDeliveryFailure = createOnceWhileLiveReporter(
      { emitWarnings: (warnings) => this.emitWarnings(warnings) },
      () => !this.closing.signal.aborted,
      () => deliveryObserverFailedWarning(this.elwoodSessionId, agent),
    );
  }

  protected shouldCaptureApiPrompt(_options?: SendOptions): boolean {
    return true;
  }

  protected createPromptReceipt?(publish: (outcome: ElwoodDeliveryOutcome) => void): QueuedReceipt;

  /** Explicit Codex prompts also use private receipts when the host omitted its send ID. */
  protected openDelivery(
    options: DeliveryOptions | undefined,
    kind: TextSubmissionKind,
  ): SendDelivery {
    const onRetainedDraftBlocked = options?.onRetainedDraftBlocked;
    const sendId = readSendId(options);
    const unchanged = (before: BeforePasteEnter | undefined) => before;
    const publish = (outcome: ElwoodDeliveryOutcome) => {
      if (sendId === undefined) return;
      const event = Object.freeze({
        elwoodSessionId: this.elwoodSessionId,
        agent: this.agentKind,
        sendId,
        ...outcome,
      });
      this.deliveries.observeErrors(
        this.reportDeliveryFailure,
        () => this.deliveries.emit("delivery", event, true),
        true,
      );
    };
    const queued = explicitPromptKinds[kind] ? this.createPromptReceipt?.(publish) : undefined;
    const retain = queued !== undefined && typeof onRetainedDraftBlocked === "function";
    if ((retain || this.activeRetained) && isInSessionStopInput(this)) {
      throw elwoodError(
        "invalid_input_target",
        "A retained Codex prompt cannot wait inside a Stop callback.",
      );
    }
    if (!queued && sendId === undefined) return { follow: unfollowed, capture: unchanged };
    const receipt = queued ?? new DeliveryReceipt(publish);
    const retainedOwner = retain ? {} : undefined;
    const retained = retain
      ? (before: BeforePasteEnter | undefined) =>
          captureRetainedPrompt(
            receipt,
            onRetainedDraftBlocked,
            this.reportDeliveryFailure,
            () => {
              this.activeRetained = retainedOwner;
            },
            before,
          )
      : undefined;
    return {
      // Raw caller input revokes ordinary API attribution, not retained delivery.
      receipt: retained ? undefined : receipt,
      sendId,
      follow: (sent) =>
        receipt.publishAfter(
          retained
            ? sent.finally(() => {
                if (this.activeRetained === retainedOwner) this.activeRetained = undefined;
              })
            : sent,
        ),
      capture: queued
        ? (before) => queued.capture(retained ? retained(before) : before)
        : unchanged,
    };
  }
}
