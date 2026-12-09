/** Content digests for transient prompt identities (PRD §5.3, §5.4). */
import { createHash } from "node:crypto";

/** Hash UTF-16 code units so lone surrogates stay distinct, including across chunk boundaries. */
export function digestPromptChunks(chunks: Iterable<string>): string {
  const hash = createHash("sha256");
  for (const chunk of chunks) hash.update(chunk, "utf16le");
  return hash.digest("hex");
}

export function digestPrompt(text: string): string {
  return digestPromptChunks([text]);
}
