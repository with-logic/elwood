/** Compact identities for normalized prompts in session memory (PRD §5.3, §5.4). */
import { createHash } from "node:crypto";

/** Hash UTF-16 code units so distinct unpaired surrogates stay distinct as in string equality. */
export function digestPrompt(text: string): string {
  return createHash("sha256").update(text, "utf16le").digest("hex");
}
