/** Verify Claude's two native trust path layouts against the checked launch (C-ATTN-07). */
import type { IBufferCell } from "@xterm/headless";
import { claudeCompactTrustDisclosure } from "../../core/trust/copy/claude-workspace.ts";
import { hasTrustConversationBefore } from "../../core/trust/dialog.ts";
import type { ElwoodTerminal, TerminalSnapshot, XtermTerminal } from "../../terminal/headless.ts";
import { hasUnwrappedRowEndPadding } from "../../terminal/snapshot.ts";
import type { ClaudeLaunchTrustEvidence } from "./target.ts";

// The legacy prelude begins above the question. Never use a distant path.
const workspacePreludeRows = 8;

/** The compact menu puts the path in one block between the heading and its copy. */
export function verifyCompactPath(
  scope: ClaudeLaunchTrustEvidence["scope"],
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
  heading: number,
  bodyEnd: number,
): boolean {
  if (hasTrustConversationBefore(frame.lines, heading)) return false;
  const tail = frame.lines.slice(heading + 1, bodyEnd);
  const path = tail.findIndex((row) => row.trim() !== "");
  if (path < 0) return false;
  const below = tail.slice(path);
  const end = below.findIndex((row) => row.trim() === "");
  if (end <= 0) return false;
  const body = below.slice(end).join(" ").trim().replace(/\s+/g, " ");
  return (
    body === claudeCompactTrustDisclosure &&
    matchesWorkspacePath(
      terminal.xterm,
      heading + 1 + path,
      below.slice(0, end),
      scope.physicalLaunchPath,
    )
  );
}

export function verifyPrelude(
  scope: ClaudeLaunchTrustEvidence["scope"],
  terminal: ElwoodTerminal,
  frame: TerminalSnapshot,
  endRow: number,
): boolean {
  const first = Math.max(0, endRow - workspacePreludeRows);
  const prelude = frame.lines.slice(first, endRow);
  const heading = prelude.findIndex((row) => row.trim() === "Accessing workspace:");
  if (heading < 0 || hasTrustConversationBefore(frame.lines, first + heading)) return false;
  const details = prelude.slice(heading + 1);
  const firstPathRow = details.findIndex((row) => row.trim().length > 0);
  if (firstPathRow < 0) return false;
  const lastPathRow = details.findLastIndex((row) => row.trim().length > 0);
  const pathRows = details.slice(firstPathRow, lastPathRow + 1);
  const viewportRow = first + heading + 1 + firstPathRow;
  return matchesWorkspacePath(terminal.xterm, viewportRow, pathRows, scope.physicalLaunchPath);
}

function matchesWorkspacePath(
  xterm: XtermTerminal,
  firstRow: number,
  rows: readonly string[],
  expectedPath: string,
): boolean {
  const lastRow = firstRow + rows.length - 1;
  if (!hasUnwrappedRowEndPadding(xterm, { viewportRow: lastRow, rightInsetColumns: 0 }))
    return false;
  if (rows.length === 1) return rows[0]?.trimStart() === expectedPath;

  // Claude's renderer wraps at the two margins, rather than using xterm's
  // soft wrap. Each nonfinal row must fill the whole payload width.
  const buffer = xterm.buffer.active;
  const rightMargin = xterm.cols - 1;
  const exactMargins = rows.every((_, offset) => {
    const line = buffer.getLine(buffer.baseY + firstRow + offset);
    if (line?.isWrapped !== false || !isUnusedCell(line.getCell(0))) return false;
    if (offset === rows.length - 1) return true;
    // A width-zero cell is the trailing column of an occupied wide glyph.
    const payloadEnd = line.getCell(rightMargin - 1);
    return (
      isUnusedCell(line.getCell(rightMargin)) &&
      (payloadEnd?.getWidth() === 0 || Boolean(payloadEnd?.getChars()))
    );
  });
  return exactMargins && rows.map((row) => row.slice(1)).join("") === expectedPath;
}

function isUnusedCell(cell: IBufferCell | undefined): boolean {
  return cell?.getChars() === "" && cell.getWidth() === 1;
}
