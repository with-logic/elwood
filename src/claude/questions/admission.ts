/** Select existing Claude picker owners whose public requests a hook makes ambiguous (PRD §5.10). */
import { questionPromptIdsCompatible } from "../hooks/prompt-id.ts";
import type { Candidate } from "./candidate.ts";
import type { QuestionHookBinding } from "./hook-binding.ts";

/**
 * For a newly allocated candidate generation, including a replacement, return other visible
 * owners with compatible prompt IDs when either tool-use ID is missing. For existing
 * candidates, return the visible targets only when at least two could own the panel.
 */
export function panelRivalsAtAdmission(
  { created, targets }: QuestionHookBinding,
  panelOwners: ReadonlySet<Candidate>,
): readonly Candidate[] {
  if (!created) {
    // A unique mirror keeps the same picker. An unresolved choice between existing
    // calls matters only when more than one of them could own the visible panel.
    if (targets.length < 2) return [];
    const visible = targets.filter((candidate) => panelOwners.has(candidate));
    return visible.length > 1 ? visible : [];
  }
  if (!panelOwners.has(created)) return [];
  return [...panelOwners].filter((other) => {
    const missingToolId = other.toolUseId === undefined || created.toolUseId === undefined;
    return (
      other !== created &&
      missingToolId &&
      questionPromptIdsCompatible(other.promptId, created.promptId)
    );
  });
}
