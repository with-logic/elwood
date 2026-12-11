/** Native UserPromptSubmit echo for a rejected padded CRLF prompt (PRD §5.8, C-E2E-46). */
import { claudePasteEnvelopeId } from "../../../src/claude/pasted-content.ts";
import type { ElwoodAgentKind } from "../../../src/core/activity/index.ts";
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

/** Codex echoes normalized text. Claude may echo the flat text or a paste envelope
 * keyed by the native hook's session_id. */
export function matchesRejectedPromptEcho({
  agent,
  prompt,
  nativeSessionId,
}: {
  agent: ElwoodAgentKind;
  prompt: string;
  nativeSessionId: string;
}): boolean {
  switch (agent) {
    case "codex":
      return prompt === expectedPromptEcho.codex;
    case "claude": {
      if (prompt === expectedPromptEcho.claude) return true;
      const id = claudePasteEnvelopeId(nativeSessionId);
      return id !== undefined && prompt === claudePasteEnvelope(expectedPromptEcho.claude, id);
    }
  }
}
