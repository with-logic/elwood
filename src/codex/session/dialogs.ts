/**
 * A Codex session's native dialogs: its workspace trust question and its update offer share
 * `listDialogs`, `dialog` events, and `answerDialog`, which answers the offer only with a skip
 * choice (PRD §5.13, C-ATTN-07, C-ATTN-08, C-ATTN-12, C-ATTN-13).
 */
import { answerFailure } from "../../core/dialogs/answer-failure.ts";
import type {
  ElwoodDialogAnswerOptions,
  ElwoodDialogEvent,
  ElwoodDialogRequest,
} from "../../core/dialogs/types.ts";
import { noteHostAnswerDialogCall } from "../../runtime/session/session-input.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { CodexUpdateAnswers, type StartCodexUpdateAnswer } from "../update/answer.ts";
import { CodexUpdateDialogs } from "../update/dialogs.ts";
import { CodexWorkspaceTrustDialogs } from "../workspace-trust/dialogs.ts";

type DialogListener = (event: ElwoodDialogEvent) => unknown;
type CodexSessionDialogsInput = ConstructorParameters<typeof CodexWorkspaceTrustDialogs>[0] & {
  /** The session's frame failure report, which update discovery uses (C-API-72). */
  readonly reportFailure: () => void;
  /** The startup responder's host answer to the update offer on screen. */
  readonly answerUpdate: StartCodexUpdateAnswer;
};

export class CodexSessionDialogs {
  readonly trust: CodexWorkspaceTrustDialogs;
  readonly update: CodexUpdateDialogs;
  private readonly updateAnswers: CodexUpdateAnswers;
  private readonly terminal: () => ElwoodTerminal;

  constructor(input: CodexSessionDialogsInput) {
    this.terminal = input.terminal;
    this.trust = new CodexWorkspaceTrustDialogs(input);
    const { observeNotifications } = this.trust;
    this.update = new CodexUpdateDialogs({ ...input, observeNotifications });
    this.updateAnswers = new CodexUpdateAnswers(input.answerUpdate, input.terminal);
  }

  async list(): Promise<readonly ElwoodDialogRequest[]> {
    const trust = await this.trust.discovery.list();
    const update = this.update.currentOffer()?.request;
    return update ? [...trust, update] : trust;
  }

  /**
   * The listed update request is answered here; any other ID is trust's to answer or refuse.
   * Every call re-arms the backstop's release, as raw caller input does (C-API-76).
   */
  answerDialog(requestId: string, choiceId: string, options?: ElwoodDialogAnswerOptions) {
    noteHostAnswerDialogCall(this.terminal());
    const update = this.update.currentOffer();
    if (update?.request.id === requestId)
      return this.updateAnswers.answer(update, choiceId, options);
    if (this.updateAnswers.isPending(requestId)) return Promise.reject(answerFailure("busy"));
    return this.trust.answerDialog(requestId, choiceId, options);
  }

  /** The first readiness ends the startup window for both dialogs. */
  endStartup(): void {
    this.trust.discovery.endStartup();
    this.update.endDiscovery();
  }

  bind(terminal: ElwoodTerminal, closing: AbortSignal): void {
    this.trust.bind(terminal, closing);
    this.update.bind(terminal, closing);
  }

  listenerAdded(handler: DialogListener): void {
    this.trust.listenerAdded(handler);
    this.update.listenerAdded(handler);
  }

  listenerRemoved(handler: DialogListener): void {
    this.trust.listenerRemoved(handler);
    this.update.listenerRemoved(handler);
  }
}
