/** Native UserPromptSubmit echo for a rejected padded CRLF prompt (PRD §5.8, C-E2E-46). */
import { createHash } from "node:crypto";
import { claudePasteEnvelope } from "../../fixtures/claude-paste.ts";

export const paddedPrompt = "  Reply exactly: ECHO.\r\nDo not use tools.\n";
// Claude 2.1.332 collapsed four lines to one paste pill when its envelope was enabled.
export const claudeRejectedPaste =
  '  Reply exactly: ECHO.\r\nDo not use tools.\n<pasted_content id="abcd">\nEnd of paste.\n';

// Both composers normalize CRLF and discard trailing whitespace. Claude keeps leading spaces.
export const expectedPromptEcho = {
  claude: '  Reply exactly: ECHO.\nDo not use tools.\n<\\pasted_content id="abcd">\nEnd of paste.',
  codex: "Reply exactly: ECHO.\nDo not use tools.",
} as const;

export function matchesRejectedPromptEcho(
  agent: keyof typeof expectedPromptEcho,
  prompt: string,
  sessionId: string,
): boolean {
  if (agent === "codex") return prompt === expectedPromptEcho.codex;
  if (prompt === expectedPromptEcho.claude) return true;
  const id = createHash("sha256").update(sessionId).digest("hex").slice(0, 4);
  return prompt === claudePasteEnvelope(expectedPromptEcho.claude, id);
}
