/** Verify both physical writes when an unconfirmed Enter releases the next text send (C-API-73). */
import { controlOperationTraits } from "../../core/control-queue/traits.ts";
import type { MessageWriteGuard, QueuedOperation } from "../../core/control-queue/types.ts";
import { elwoodError } from "../../core/errors.ts";
import { submittedComposer } from "../../core/input/composer-owner.ts";
import type { NativeComposerInput } from "../../core/input/paste-guard.ts";
import { digestPrompt } from "../../core/input/prompt-digest.ts";
import { captureNativePaintGeneration } from "../../terminal/cursor.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";

export const composerClearanceTimeoutMs = 15_000;

export function needsFreshComposer({ kind, attach, origin }: QueuedOperation): boolean {
  return (
    kind === "forced_prompt" ||
    controlOperationTraits[kind].submitMode === "command" ||
    attach !== undefined ||
    (origin.kind === "caller" && origin.awaitInputConsumption === true)
  );
}

/** Text that can look the same after terminal whitespace normalization is ambiguous. */
export function visibleDraftIdentity(text: string): string {
  return digestPrompt(text.replace(/\r\n?/g, "\n").replaceAll("\t", " ").trim());
}

export type SuccessorProof = {
  readonly isStaged: () => boolean;
  readonly observePaste: () => void;
  readonly preserveUnownedDraft: (work: () => Promise<void>) => () => Promise<void>;
};

export function prepareSuccessorProof(
  terminal: ElwoodTerminal,
  composer: () => NativeComposerInput,
  predecessor: { readonly identity: string | undefined; readonly cleared: () => boolean },
  text: string,
  marker: string | undefined,
): SuccessorProof {
  const distinct = visibleDraftIdentity(text) !== predecessor.identity;
  let repainted: (() => boolean) | undefined;
  const isStaged = () =>
    repainted?.() === true && composer().matchesVisibleDraft?.(text, marker) === true;
  return {
    isStaged,
    observePaste: () => {
      const unambiguous = distinct || predecessor.cleared();
      const paintedAfterPaste = captureNativePaintGeneration(terminal);
      repainted = () => unambiguous && paintedAfterPaste() !== undefined;
    },
    preserveUnownedDraft: (work) => () =>
      work().catch((error: unknown) => {
        // Release cleanup bookkeeping without erasing a draft we cannot attribute.
        if (!isStaged()) submittedComposer(terminal);
        throw error;
      }),
  };
}

export function guardUnconfirmedSuccessor(
  isEmpty: () => boolean,
  proof: Pick<SuccessorProof, "isStaged" | "observePaste">,
  existing: MessageWriteGuard | undefined,
): MessageWriteGuard {
  let heldSince: number | undefined;
  return (phase) => {
    if (!(isEmpty() || (phase !== "paste" && proof.isStaged()))) {
      if (phase === "recovery") return false;
      const now = performance.now();
      heldSince ??= now;
      if (now - heldSince < composerClearanceTimeoutMs) return false;
      throw elwoodError("wait_timeout", "The previous message draft did not clear.");
    }
    if (existing?.(phase) === false) return false;
    if (phase === "paste") proof.observePaste();
    return true;
  };
}
