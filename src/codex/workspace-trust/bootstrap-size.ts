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
const legacyPathPadding = 2;

export type CodexTrustBootstrap = {
  readonly size: TerminalSize;
  fit(size: TerminalSize): TerminalSize;
  release(): TerminalSize | undefined;
};

export function codexTrustBootstrap(
  requested: TerminalSize,
  evidence: CodexLaunchTrustEvidence | undefined,
): CodexTrustBootstrap | undefined {
  if (!evidence?.targets.length) return undefined;
  if (!evidence.aliases.some((path) => legacyRowMayReachEdge(path, requested.cols)))
    return undefined;
  const minCols = requested.cols + legacyPathPadding;
  let pending: TerminalSize | undefined = requested;
  return {
    size: { cols: minCols, rows: requested.rows },
    fit(size) {
      if (pending === undefined) return size;
      pending = size;
      return { cols: Math.max(minCols, size.cols), rows: size.rows };
    },
    release() {
      const size = pending;
      pending = undefined;
      return size;
    },
  };
}

function legacyRowMayReachEdge(path: string, cols: number): boolean {
  const row = legacyLocationPreludePrefix + path;
  const bytes = Buffer.byteLength(row);
  // ASCII has one cell per printed byte. For other paths use the byte count as
  // an upper bound on the cell width, so a wide glyph cannot hide an exact fill.
  return bytes > cols - legacyPathPadding && (bytes <= cols || bytes !== row.length);
}

export function restoreCodexTrustSize(
  bootstrap: CodexTrustBootstrap | undefined,
  pty: PtyProcess,
  terminal: ElwoodTerminal,
  elwoodSessionId: string,
  warnings: SessionWarningSink,
): void {
  const size = bootstrap?.release();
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
