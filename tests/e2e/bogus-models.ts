/** Unsupported model names for real-CLI rejection scenarios (PRD §12). */

/** A model Codex does not serve: it refuses a turn on it before any quota is used. */
export const bogusCodexModel = "gpt-elwood-nonexistent-model";
/** A model name real Claude refuses before any model quota is consumed. */
export const bogusClaudeModel = "elwood-bogus-model";
