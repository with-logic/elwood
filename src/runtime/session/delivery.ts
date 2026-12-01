/** Opens a delivery receipt for each low-level send that carries a caller ID (PRD §5.4, C-API-73). */
import type { ElwoodAgentKind } from "../../core/activity/index.ts";
import { DeliveryReceipt } from "../../core/delivery/receipt.ts";
import type { SendOptions } from "../../core/images/types.ts";
import { readSendId } from "../../core/input/send-id.ts";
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

/** A send's caller ID, its receipt when it is a low-level send, and how to follow the send. */
type SendDelivery = {
  readonly follow: (sent: Promise<void>) => Promise<void>;
} & (
  | { readonly sendId?: never; readonly receipt?: never }
  | { readonly sendId: string; readonly receipt: DeliveryReceipt }
);

/** A send without a caller ID gets no receipt, so its promise is returned as it is. */
const unfollowed = (sent: Promise<void>) => sent;

/**
 * The session layer that keeps what a receipt names and where it is published: the session's
 * own event emitter, which also carries its status events.
 */
export abstract class DeliverySessionBase extends QuestionSessionBase {
  private readonly deliveries: SessionStatusEmitter;
  private readonly agentKind: ElwoodAgentKind;
  private readonly reportDeliveryFailure: () => void;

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

  /** Read the caller ID once. Ergonomic sends pass none, so only low-level sends get a receipt. */
  protected openDelivery(options: SendOptions | undefined): SendDelivery {
    const sendId = readSendId(options);
    if (sendId === undefined) return { follow: unfollowed };
    const base = { elwoodSessionId: this.elwoodSessionId, agent: this.agentKind, sendId };
    const receipt = new DeliveryReceipt((outcome) =>
      this.deliveries.observeErrors(
        this.reportDeliveryFailure,
        () => this.deliveries.emit("delivery", Object.freeze({ ...base, ...outcome }), true),
        true,
      ),
    );
    return {
      sendId,
      receipt,
      follow: (sent) => receipt.publishAfter(sent),
    };
  }
}
