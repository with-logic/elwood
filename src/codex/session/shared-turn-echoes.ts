/** Record distinct native submit echoes for Codex shared-turn receipts (PRD §5.4, C-API-70/73). */
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import {
  maxCorrelatedPromptCodeUnits,
  type NativePromptSubmit,
} from "../../runtime/session/prompt-submissions/draft.ts";
import type { CodexHookEventFor } from "../hooks/index.ts";

const maxSharedTurnEchoes = 64;
type Submit = Pick<CodexHookEventFor<"UserPromptSubmit">, "session_id" | "turn_id" | "prompt">;

/** Only a turn whose first observed submit came from the verified root has complete history. */
export class CodexSharedTurnEchoes {
  private turnId: string | undefined;
  private readonly digests = new Set<string>();

  submit(event: Submit, rootSessionId: string | undefined): NativePromptSubmit {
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
