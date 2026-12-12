/** Content-free diagnostic when startup cannot restore the requested terminal size (C-API-39). */
import type { ElwoodAgentKind } from "../activity/index.ts";
import type { ElwoodWarningEvent, TerminalSize } from "../types.ts";
import { boundedErrorToken, isResizeErrorCode } from "./reasons.ts";

export function resizeRestoreFailedWarning(
  agent: ElwoodAgentKind,
  elwoodSessionId: string,
  size: TerminalSize,
  error: unknown,
): ElwoodWarningEvent {
  // Only an allowlisted resize errno/error-name survives; any raw system message
  // collapses to `UnknownError` via the shared bounded-token helper (§5.7).
  const errorCode = boundedErrorToken(error, isResizeErrorCode);
  return {
    elwoodSessionId,
    agent,
    source: "lifecycle",
    code: "resize_restore_failed",
    severity: "warning",
    message: `Could not restore terminal to ${size.cols}x${size.rows} after bootstrap (${errorCode}); keeping the current terminal size.`,
    requestedCols: size.cols,
    requestedRows: size.rows,
    errorCode,
    raw: `resize_restore_failed cols=${size.cols} rows=${size.rows} code=${errorCode}`,
  };
}
