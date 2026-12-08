/**
 * What Codex draws after Elwood skips its update prompt (PRD §5.5, C-CODEX-27). Codex 0.171
 * and later first repaint the screen the prompt replaced, the boot composer on a start or
 * the `Resuming session…` placeholder on a resume, and then the configured composer.
 */

import type { LateGate } from "../../runtime/readiness/backstop-release.ts";
import {
  codexPlaceholders,
  composerRowStart,
  hasNativeDialogEvidence,
} from "../screen/clearance.ts";
import { classifyCodexFooter, unknownCols } from "../screen/footer.ts";

const numberedChoice = /^[›»]\s*\d+[.)]\s*\S/;
const placeholders = [...codexPlaceholders];
/**
 * The rows above Codex's composer are its transcript, as on a live screen, so user history
 * and assistant replies there are not dialog evidence.
 */
const transcriptAboveComposer = true;

/**
 * A native dialog: the last caret row selects a numbered choice, or the rows above it hold
 * dialog chrome outside user history and assistant replies (C-TRUST-01 evidence).
 */
export function codexDialogVisible(frame: string): boolean {
  const rows = frame.split("\n");
  const at = rows.findLastIndex((row) => composerRowStart.test(row));
  if (numberedChoice.test(rows[at] ?? "")) return true;
  return hasNativeDialogEvidence(at < 0 ? rows : rows.slice(0, at), transcriptAboveComposer);
}

/**
 * Codex's boot composer or resume placeholder, the composer before Codex paints its status
 * footer: its last composer row holds a native placeholder over the shortcuts hint, with no
 * status row, and no dialog is drawn. With a status row it would be the configured composer,
 * which only live clearance confirms (C-CODEX-12). `cols` is the width of the terminal that
 * drew the frame: only with it does Codex 0.174's rule beneath the composer count (C-CODEX-29).
 */
export function codexUnconfiguredComposerVisible(frame: string, cols = unknownCols): boolean {
  // The backstop asks on every frame until the late gate passes (C-API-76): a frame with no
  // native placeholder anywhere is ruled out before any split.
  if (!placeholders.some((placeholder) => frame.includes(placeholder))) return false;
  const rows = frame.split("\n").map((row) => row.trimEnd());
  const at = rows.findLastIndex((row) => composerRowStart.test(row));
  const row = rows[at];
  if (row === undefined || !codexPlaceholders.has(row.slice(1).trim())) return false;
  if (codexDialogVisible(frame)) return false;
  // Without a status row, any footer row left is the hint.
  const below = rows.slice(at + 1);
  return classifyCodexFooter(below, cols)?.hasStatus === false && below.some(Boolean);
}

/**
 * Codex's unconfigured composer, its boot composer and the one under its resume placeholder, as
 * a late startup gate (C-API-76): Codex 0.164 has drawn its trust prompt up to 31 s after the
 * boot composer under load, so neither takes the backstop's release until 60 seconds after
 * Codex's first frame after the launch handoff, whatever the host's backstop.
 */
export const codexUnconfiguredComposerLateGate: LateGate = {
  screen: codexUnconfiguredComposerVisible,
  delayMs: 60_000,
};
