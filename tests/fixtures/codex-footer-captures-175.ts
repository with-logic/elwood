/**
 * Codex 0.175.0 footers, captured 2026-12-09 on macOS (C-CODEX-26): the composer region,
 * from the composer row to the hint row, of a real `startCodex` session at 40 columns with a
 * private `CODEX_HOME` and a model name Codex does not know (no model quota): a GPT name, and
 * one that is not (C-CODEX-28). The temp-folder id was replaced with text of the same length,
 * so every row length and break point is as Codex drew it.
 */
import type { CapturedFooter } from "./codex-footer-captures-170.ts";

/**
 * Codex wraps its ` · ` separator with the item after it: the status row ends at 38 columns,
 * with room for ` ·` but not the path, and the next row starts with `· `.
 */
export const codexSeparatorWrapFooters175: readonly CapturedFooter[] = [
  {
    shape: "separator carried to the next row, short warnings badge",
    cols: 40,
    wrapped: true,
    rows: [
      "› Ask Codex to do anything",
      "────────────────────────────────────────",
      "  gpt-elwood-nonexistent-model default",
      "  · /private/var/folders/00/",
      "  temporary_folder_identifier_00/T/…",
      "  ← for agents                 ⚠ 3 · f2",
    ],
  },
  {
    // A name that is not a GPT name proves its row only with the directory Codex carried.
    shape: "separator carried to the next row after a model that is not a GPT name",
    cols: 40,
    wrapped: true,
    rows: [
      "› Ask Codex to do anything",
      "────────────────────────────────────────",
      "  elwood-footer-model-nonexist default",
      "  · /private/var/folders/00/",
      "  temporary_folder_identifier_00/T/…",
      "  ← for agents                 ⚠ 3 · f2",
    ],
  },
];
