/**
 * Codex 0.175.0's Folder access prompt as captured at 100, 70 and 40 columns, with the folder
 * rows replaced: Codex wraps a path at `cols − 4` characters under a two-column indent, leaving
 * a two-cell right margin (docs/cli-behavior.md, C-TRUST-02).
 */
import { capturedFrame } from "./captured-frames.ts";

export type FolderAccessCols = 100 | 70 | 40;

/** The capture `cols` wide, with `rows` drawn, indented, where its folder rows were. */
export function folderAccessRows(cols: FolderAccessCols, rows: readonly string[]): string {
  const lines = capturedFrame(`codex-0.175.0/trust/folder-access-w${cols}`).trimEnd().split("\n");
  const title = lines.findIndex((line) => line.trim() === "Folder access");
  const blank = lines.findIndex((line, row) => row > title && line.trim() === "");
  const drawn = rows.map((row) => `  ${row}`.padEnd(cols - 2));
  return [...lines.slice(0, title + 1), ...drawn, ...lines.slice(blank)].join("\n");
}

/** The prompt naming `path`, wrapped as Codex wraps it, after the repository `note` if any. */
export function folderAccess175(cols: FolderAccessCols, path: string, note?: string): string {
  const width = cols - 4;
  const rows = note === undefined ? [] : [note];
  for (let at = 0; at < path.length; at += width) rows.push(path.slice(at, at + width));
  return folderAccessRows(cols, rows);
}
