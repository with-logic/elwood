/** Native UserPromptSubmit echo for a rejected padded CRLF prompt (PRD §5.8, C-E2E-46). */
export const paddedPrompt = "  Reply exactly: ECHO.\r\nDo not use tools.\n";
// Both composers normalize CRLF and discard trailing whitespace. Claude keeps leading spaces.
export const expectedPromptEcho = {
  claude: "  Reply exactly: ECHO.\nDo not use tools.",
  codex: "Reply exactly: ECHO.\nDo not use tools.",
} as const;
