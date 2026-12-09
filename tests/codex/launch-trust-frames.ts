/**
 * Codex workspace prompts as the real CLI draws them for a session's own launch folder. Under
 * `autotrust`, Elwood answers one only when the folder it names is the launch target, so a
 * test that expects an answer draws the prompt for its session's folder (PRD §5.4, C-TRUST-02).
 */
import { realpathSync } from "node:fs";
import { codexTrust } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

/** The folder the native captures were taken in, which a test's prompt replaces. */
const capturePath = "/tmp/elwood-native-CAPTURE";

/** The launch folder as Codex prints it: its physical path. */
export const nativePath = (cwd: string): string => realpathSync.native(cwd);

/** A captured Folder access frame (`codex-0.164.0/trust/folder-access`, ...) naming `cwd`. */
export function folderAccessFor(
  cwd: string,
  capture = "codex-0.164.0/trust/folder-access",
): string {
  const frame = capturedFrame(capture).trimEnd();
  if (!frame.includes(capturePath)) throw new Error(`${capture} does not name ${capturePath}`);
  return frame.replace(capturePath, nativePath(cwd));
}

/** Codex's earlier workspace prompt, with its `You are in` row naming `cwd`. */
export function legacyTrustFor(cwd: string): string {
  const body = codexTrust
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `> You are in ${nativePath(cwd)}\n\n${body}\n\n› 1. Yes, continue\n  2. No, quit\n\n  Press enter to continue`;
}
