/**
 * Track one unambiguous live API prompt at a time (PRD §5.4, C-API-70, C-API-71).
 * Only pending guidance written during a running turn can claim a hook under that turn's ID.
 */
import type { ApiPromptPresentation } from "../../core/activity/prompt-presentation.ts";
import { hasPromptText } from "../../core/activity/prompt-text.ts";
import type { SendOptions } from "../../core/images/types.ts";
import type { PasteDispatch, PasteGuard } from "../../core/input/paste-guard.ts";
import { readSendId } from "../../core/input/send-id.ts";
import {
  nativeRenderEvidenceIntact,
  onNativeRenderEvidenceInvalidated,
} from "../../terminal/cursor.ts";
import { observeInputWrite } from "../../terminal/forwarded-input.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import type { SubmitKind } from "./image-attach.ts";
import { onCallerInput } from "./session-input.ts";

const maxCorrelatedPromptCodeUnits = 65_536;
const maxNativeTurnIds = 1_024;
const maxNativeTurnIdCodeUnits = 128;

export type PromptNormalizer = (
  payload: string,
  maxNormalizedCodeUnits: number,
) => string | undefined;

type Submission = {
  readonly expectedNormalizedPrompt: string | undefined;
  pasted: boolean;
  entered: boolean;
  api?: Pick<ApiPromptPresentation, "text" | "sendId"> & { readonly kind: SubmitKind };
};

export class PromptSubmissions {
  private draft: Submission | undefined;
  private readonly nativeTurnIds = new Map<string, "live" | "replay">();
  private readonly terminal: ElwoodTerminal;
  private readonly normalizePayload: PromptNormalizer;
  private track = true;

  constructor(terminal: ElwoodTerminal, closing: AbortSignal, normalizePayload: PromptNormalizer) {
    this.terminal = terminal;
    this.normalizePayload = normalizePayload;
    const stopInput = onCallerInput(terminal, this.revoke);
    const stopRender = onNativeRenderEvidenceInvalidated(terminal, this.revoke);
    closing.addEventListener(
      "abort",
      () => {
        stopInput();
        stopRender();
        this.revoke();
      },
      { once: true },
    );
  }

  guard(guard: PasteGuard): PasteGuard {
    return {
      ...guard,
      // Claude's working composer is empty to every send; only guidance can claim a reused ID.
      observePaste: (payload, empty) =>
        this.prepare(
          payload,
          nativeRenderEvidenceIntact(this.terminal)
            ? (empty ?? guard.workingEmptyFrame?.())
            : undefined,
        ),
      beforeCommand: () => {
        if (this.draft?.pasted) this.revoke();
      },
    };
  }

  private prepare(payload: string, empty: object | undefined): PasteDispatch | undefined {
    if (!this.track) return undefined;
    if (this.draft?.pasted) {
      this.revoke();
      return undefined;
    }
    const expectedNormalizedPrompt =
      empty && payload.length <= maxCorrelatedPromptCodeUnits
        ? this.normalizePayload(payload, maxCorrelatedPromptCodeUnits)
        : undefined;
    const draft = { expectedNormalizedPrompt, pasted: false, entered: false };
    this.draft = draft;
    return (data, dispatch) =>
      observeInputWrite(
        this.terminal.xterm,
        (actual) => {
          if (actual !== data || this.draft !== draft) return undefined;
          if (data === "\r")
            return () => {
              draft.entered = draft.pasted;
            };
          return () => {
            draft.pasted = true;
          };
        },
        dispatch,
      );
  }

  /** Capture options at admission. Record the original text just before the first Enter. */
  captureCaller(
    text: string,
    options: SendOptions | undefined,
    beforeEnter: ((payload: string) => void) | undefined,
    kind: SubmitKind,
  ): (payload: string) => void {
    const sendId = readSendId(options);
    return (payload) => {
      const draft = this.draft;
      if (
        draft?.expectedNormalizedPrompt !== undefined &&
        text.length <= maxCorrelatedPromptCodeUnits
      ) {
        draft.api = { kind, text, ...(sendId === undefined ? {} : { sendId }) };
      }
      beforeEnter?.(payload);
    };
  }

  /** Cleanup can retire an unsubmitted draft only after native empty-composer proof. */
  cleared = (): void => {
    if (!this.draft?.entered) this.draft = undefined;
  };

  /** Associate before publishing the hook activity. Claude supplies displayed text to normalize.
   * Codex supplies its canonical hook prompt directly. */
  observeNativeSubmit({
    turnId,
    nativePrompt,
    displayedNativeText,
    replayed,
  }: {
    readonly turnId: string;
    readonly nativePrompt: string | undefined;
    readonly displayedNativeText?: string | undefined;
    readonly replayed?: boolean;
  }): ApiPromptPresentation | undefined {
    if (!this.track) return undefined;
    const prior = this.recordTurnId(turnId, replayed);
    const draft = this.draft;
    if (prior === undefined || !draft?.entered) return undefined;
    const api = draft.api;
    const reusedOrdinary = prior !== "new" && api?.kind !== "guidance";
    // A visible Claude queue hook can retire an ordinary send under a previously live ID.
    if (reusedOrdinary && !(prior === "live" && displayedNativeText !== undefined && api))
      return undefined;
    const comparable =
      displayedNativeText === undefined
        ? nativePrompt
        : this.normalizePayload(displayedNativeText, maxCorrelatedPromptCodeUnits);
    if (
      nativePrompt === undefined ||
      !hasPromptText(nativePrompt) ||
      draft.expectedNormalizedPrompt === undefined ||
      comparable !== draft.expectedNormalizedPrompt
    ) {
      if (!reusedOrdinary) this.revoke();
      return undefined;
    }
    this.draft = undefined;
    if (reusedOrdinary || !api) return undefined;
    return {
      text: api.text,
      ...(api.sendId === undefined ? {} : { sendId: api.sendId }),
      nativePrompt,
      promptProvenance: { origin: "api", input: "pasted" },
      turnId,
    };
  }

  private recordTurnId(turnId: string, replayed = false) {
    const prior = this.nativeTurnIds.get(turnId);
    if (prior === undefined) {
      const validId = turnId.length > 0 && turnId.length <= maxNativeTurnIdCodeUnits;
      const hasHistoryRoom = this.nativeTurnIds.size < maxNativeTurnIds;
      if (!(validId && hasHistoryRoom)) {
        if (!replayed) this.revoke();
        return undefined;
      }
      if (replayed) this.nativeTurnIds.set(turnId, "replay");
    }
    // Replays can introduce IDs without interacting with pending input.
    if (replayed) return undefined;
    this.nativeTurnIds.set(turnId, "live");
    return prior ?? "new";
  }

  revoke = (): void => {
    this.track = false;
    this.draft = undefined;
    this.nativeTurnIds.clear();
  };
}
