/** Record distinct native submit echoes for Codex shared-turn receipts (PRD §5.4, C-API-70/73). */
import type { PreparedPaste } from "../../core/input/paste-guard.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import {
  maxCorrelatedPromptCodeUnits,
  type NativePromptSubmit,
} from "../../runtime/session/prompt-submissions/draft.ts";
import { PromptSubmissionHistory } from "../../runtime/session/prompt-submissions/history.ts";
import type {
  SubmissionIdentity,
  SubmissionLedger,
} from "../../runtime/session/submission-ledger.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";

const maxSharedTurnEchoes = 64;
type Submit = Pick<CodexHookEventFor<"UserPromptSubmit">, "session_id" | "turn_id" | "prompt">;
type SharedSubmit = NativePromptSubmit & Required<Pick<NativePromptSubmit, "recordSharedEcho">>;

/** Only a turn whose first observed submit came from the verified root has complete history. */
export class CodexSharedTurnEchoes {
  private readonly physicalEchoHistory = new PromptSubmissionHistory();
  private turnId: string | undefined;
  private readonly digests = new Set<string>();

  /** Keep physical Enter evidence independently of whether API attribution has been revoked. */
  recordPhysicalEcho(event: Submit, root: string | undefined): boolean {
    const prior = this.physicalEchoHistory.recordTurnId(event.turn_id);
    const fresh = this.submit(event, root).recordSharedEcho(
      prior === "new",
      this.physicalEchoHistory.runningTurnId,
    );
    return prior === "live" && fresh;
  }

  submit(event: Submit, rootSessionId: string | undefined): SharedSubmit {
    const { turn_id: turnId, prompt, session_id } = event;
    const verifiedRoot = session_id === rootSessionId;
    return {
      turnId,
      nativePrompt: prompt,
      recordSharedEcho: (firstSubmit, activeTurnId) => {
        if (firstSubmit) {
          this.turnId = verifiedRoot ? turnId : undefined;
          this.digests.clear();
        }
        if (!verifiedRoot || this.turnId !== turnId || activeTurnId !== turnId) return false;
        return this.recordFirstEcho(prompt);
      },
    };
  }

  private recordFirstEcho(text: string): boolean {
    if (text.length > maxCorrelatedPromptCodeUnits || this.digests.size >= maxSharedTurnEchoes)
      return false;
    const digest = digestPrompt(text);
    if (this.digests.has(digest)) return false;
    this.digests.add(digest);
    return true;
  }
}

export type Submission = {
  readonly acceptance: PreparedPaste["acceptance"];
  readonly retainedPrompt?: PreparedPaste["retainedPrompt"];
  readonly owner: () => SubmissionIdentity | undefined;
  readonly requiresNewStart: boolean;
  readonly priorTurnId: string | undefined;
  readonly normalizedPromptDigest: string;
  timer?: NodeJS.Timeout;
};

/** Confirm the current explicit Enter and its retained receipt without changing native turn ownership. */
export function confirmSharedEnter(
  session: { readonly submissionLedger?: SubmissionLedger },
  pending: ReadonlySet<Submission>,
  turnId: string,
  digest: string,
  retainedOnly = false,
): void {
  for (const entry of pending) {
    if (entry.priorTurnId !== turnId || entry.normalizedPromptDigest !== digest) continue;
    if (retainedOnly && !entry.retainedPrompt) continue;
    const owner = entry.owner();
    if (owner && session.submissionLedger!.owns(owner)) {
      entry.retainedPrompt?.confirm(turnId);
      entry.acceptance?.confirmNative();
    }
  }
}
