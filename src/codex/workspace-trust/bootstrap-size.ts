/** Leave room for native proof of a legacy Codex workspace path (C-TRUST-02). */
import { runContained } from "../../core/contained.ts";
import type { TerminalSize } from "../../core/types.ts";
import { resizeRestoreFailedWarning } from "../../core/warnings/resize-restore.ts";
import type { SessionWarningSink } from "../../core/warnings/session.ts";
import type { PtyProcess } from "../../pty/types.ts";
import { restoreHeldResize } from "../../runtime/session/resize.ts";
import type { ElwoodTerminal } from "../../terminal/headless.ts";
import { legacyLocationPreludePrefix } from "../screen/workspace-trust-copy.ts";
import type { CodexLaunchTrustEvidence } from "./launch-evidence.ts";

// The disclosure verifier requires two empty cells past a legacy path.
const legacyPathPaddingCols = 2;

export type CodexTrustBootstrap = {
  readonly startupSize: TerminalSize;
  /** Remember the request and enforce the temporary minimum width while starting. */
  fitRequestedResize(size: TerminalSize): TerminalSize;
  /** Clear the minimum and return the last requested size once. */
  takeRequestedSize(): TerminalSize | undefined;
};

export function codexTrustBootstrap(
  requestedSize: TerminalSize,
  evidence: CodexLaunchTrustEvidence | undefined,
): CodexTrustBootstrap | undefined {
  if (!evidence?.targets.length) return undefined;
  const { cols, rows } = requestedSize;
  if (!evidence.aliases.some((path) => legacyRowMayReachEdge(path, cols))) return undefined;
  const minCols = cols + legacyPathPaddingCols;
  let pending: TerminalSize | undefined = { cols, rows };
  return {
    startupSize: { cols: minCols, rows },
    fitRequestedResize(size) {
      if (pending === undefined) return size;
      const { cols, rows } = size;
      pending = { cols, rows };
      return { cols: Math.max(minCols, cols), rows };
    },
    takeRequestedSize() {
      const size = pending;
      pending = undefined;
      return size;
    },
  };
}

function legacyRowMayReachEdge(path: string, cols: number): boolean {
  const row = legacyLocationPreludePrefix + path;
  const bytes = Buffer.byteLength(row);
  const couldReachEdge = bytes > cols - legacyPathPaddingCols;
  const hasMultibyteCharacters = bytes !== row.length;
  // A 101-byte ASCII row overflows 100 columns. A 101-byte row ending in 界
  // can fit exactly because that glyph uses three UTF-8 bytes and two cells.
  return couldReachEdge && (hasMultibyteCharacters || bytes <= cols);
}

export function restoreCodexTrustSize(
  bootstrap: CodexTrustBootstrap | undefined,
  pty: PtyProcess,
  terminal: ElwoodTerminal,
  elwoodSessionId: string,
  warnings: SessionWarningSink,
): void {
  const size = bootstrap?.takeRequestedSize();
  if (size === undefined || (terminal.size.cols === size.cols && terminal.size.rows === size.rows))
    return;
  try {
    restoreHeldResize(pty, terminal, size);
  } catch (error) {
    runContained(() =>
      warnings.emitWarnings([resizeRestoreFailedWarning("codex", elwoodSessionId, size, error)]),
    );
  }
}
