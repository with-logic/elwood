/** C-API-31 and C-E2E-54 use first-turn hooks recorded on macOS on 2026-12-11 with Claude 2.1.345 (both Code Modes)
 * and Codex 0.175.0. The two sanitized Claude captures were identical.
 * The native capture checked that the 18-line input was present verbatim. Paths, identities,
 * response text, and Claude's two surrounding prompt markers were redacted before storage. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../src/core/predicates.ts";

export function personaHooks(agent: "claude" | "codex", cwd: string): Record<string, unknown>[] {
  const cli = agent === "claude" ? "claude-2.1.345" : "codex-0.175.0";
  const url = new URL(`../fixtures/${cli}/persona/hooks.jsonl`, import.meta.url);
  return readFileSync(url, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const row: unknown = JSON.parse(line);
      if (!isRecord(row)) throw new Error("Invalid native hook capture");
      return {
        ...row,
        cwd,
        transcript_path: join(cwd, "transcript.jsonl"),
        ...(row["file_path"] !== undefined && { file_path: join(cwd, "CLAUDE.md") }),
      };
    });
}
