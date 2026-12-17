/** Bound native turn IDs and retired prompt evidence (PRD §5.4, C-API-70/C-API-71). */
import { digestPrompt } from "../../../core/input/prompt-digest.ts";
import {
  maxCorrelatedPromptCodeUnits,
  type NativePromptSubmit,
  type PromptSubmissionDraft,
} from "./draft.ts";

const maxNativeTurnIds = 1_024;
export const maxNativeTurnIdCodeUnits = 128;
const maxRetiredPrompts = 64;
const maxSharedTurnEchoes = 64;

type ObservedTurn = "new" | "live" | "replay";
export const reusedTurnId: Readonly<Record<ObservedTurn, boolean>> = {
  new: false,
  live: true,
  replay: true,
};
type TurnIdRecordResult = ObservedTurn | "untrackable" | undefined;

export class PromptSubmissionHistory {
  private readonly turnIds = new Map<string, "live" | "replay">();
  private readonly retiredPromptDigests = new Set<string>();
  private activeTurnId: string | undefined;
  private sharedTurnId: string | undefined;
  private readonly activeEchoDigests = new Set<string>();

  get runningTurnId(): string | undefined {
    return this.activeTurnId;
  }

  endTurn(): void {
    this.activeTurnId = undefined;
    this.sharedTurnId = undefined;
    this.activeEchoDigests.clear();
  }

  /** Activates a native ID already observed without a visible submission. */
  activateRecordedTurn(turnId: string): boolean {
    if (this.turnIds.get(turnId) !== "replay") return false;
    this.activeTurnId = turnId;
    return true;
  }

  /**
   * Records a live ID and reports whether it is new or was seen live or as a replay.
   * An untrackable live ID is malformed or exceeds capacity. Replay observations return
   * undefined and record unseen, well-formed IDs when capacity remains.
   */
  recordTurnId(turnId: string, replayed = false): TurnIdRecordResult {
    const prior = this.turnIds.get(turnId);
    if (prior === undefined) {
      const validId = turnId.length > 0 && turnId.length <= maxNativeTurnIdCodeUnits;
      if (!validId || this.turnIds.size >= maxNativeTurnIds)
        return replayed ? undefined : "untrackable";
      if (replayed) this.turnIds.set(turnId, "replay");
    }
    if (replayed) return undefined;
    if (prior === undefined) this.activeTurnId = turnId;
    this.turnIds.set(turnId, "live");
    // The first visible hook on a replay-only ID cannot retire an ordinary draft.
    return prior ?? "new";
  }

  /** Record every eligible root echo, including submits with no pending API draft. */
  permitsReuse(
    hook: NativePromptSubmit,
    prior: ObservedTurn,
    draft: PromptSubmissionDraft | undefined,
  ): boolean {
    const { turnId } = hook;
    // Only a turn observed from its first authenticated root submit has complete echo history.
    if (prior === "new") {
      this.activeEchoDigests.clear();
      this.sharedTurnId = hook.codexRoot ? turnId : undefined;
    }
    if (turnId !== this.activeTurnId) return false;
    const fresh =
      hook.codexRoot && this.sharedTurnId === turnId && this.firstEcho(hook.nativePrompt);
    return (
      draft?.guidanceTurnId === turnId || (fresh === true && draft?.explicitPromptTurnId === turnId)
    );
  }

  private firstEcho(text: string): boolean {
    if (
      text.length > maxCorrelatedPromptCodeUnits ||
      this.activeEchoDigests.size >= maxSharedTurnEchoes
    )
      return false;
    const digest = digestPrompt(text);
    if (this.activeEchoDigests.has(digest)) return false;
    this.activeEchoDigests.add(digest);
    return true;
  }

  /** Retain replay evidence for the session. An overflow ends association instead of evicting it. */
  retirePrompt(normalizedPrompt: string): boolean {
    this.retiredPromptDigests.add(digestPrompt(normalizedPrompt));
    return this.retiredPromptDigests.size <= maxRetiredPrompts;
  }

  hasRetiredPrompt(normalizedPrompt: string): boolean {
    return (
      this.retiredPromptDigests.size > 0 &&
      this.retiredPromptDigests.has(digestPrompt(normalizedPrompt))
    );
  }

  clear(): void {
    this.endTurn();
    this.turnIds.clear();
    this.retiredPromptDigests.clear();
  }
}
