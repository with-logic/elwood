/**
 * Codex workspace prompts as the real CLI draws them for a session's own launch folder. Under
 * `autotrust`, Elwood answers one only when the folder it names is the launch target, so a
 * test that expects an answer draws the prompt for its session's folder (PRD §5.4, C-TRUST-02).
 */
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { codexTrust, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { tempDir } from "./helpers.ts";

/** The folder the 0.156.1 and 0.164.0 captures were taken in, which a test's prompt replaces. */
const capturePath = "/tmp/elwood-native-CAPTURE";
export const clear = "\u001b[2J\u001b[H";

/** The launch folder as Codex prints it: its physical path. */
export const physicalPath = (cwd: string): string => realpathSync.native(cwd);

/** `capture` naming `path` where it named `placeholder`; a capture that does not is an error. */
export function captureFor(path: string, capture: string, placeholder = capturePath): string {
  const frame = capturedFrame(capture);
  if (!frame.includes(placeholder)) throw new Error(`${capture} does not name ${placeholder}`);
  return frame.replace(placeholder, path);
}

/** A captured Folder access frame (`codex-0.164.0/trust/folder-access`, ...) naming `cwd`. */
export function folderAccessFor(
  cwd: string,
  capture = "codex-0.164.0/trust/folder-access",
): string {
  return captureFor(physicalPath(cwd), capture).trimEnd();
}

/** The same frame drawn on a cleared screen. */
export function folderAccessScreen(cwd: string, capture?: string): string {
  return `${clear}${tty(folderAccessFor(cwd, capture))}`;
}

/** Codex 0.154.0's directory prompt naming `cwd`. */
export function directoryTrustFor(cwd: string): string {
  const placeholder = "/private/tmp/elwood-native-codex-CAPTURE/project";
  return captureFor(physicalPath(cwd), "codex-0.154.0/directory", placeholder);
}

/** Codex's earlier workspace prompt, with its `You are in` row naming `cwd`. */
export function legacyTrustFor(cwd: string): string {
  const body = codexTrust
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
  return `> You are in ${physicalPath(cwd)}\n\n${body}\n\n› 1. Yes, continue\n  2. No, quit\n\n  Press enter to continue`;
}

export { folderAccess175 } from "../helpers/codex-folder-access.ts";

/** A new folder whose physical path is exactly `length` characters, on any platform's temp root. */
export function launchFolderOfLength(length: number): string {
  const base = physicalPath(tempDir());
  const name = length - base.length - 1;
  if (name < 1) throw new Error(`${base} is too long for a ${length}-character launch folder`);
  const folder = join(base, "p".repeat(name));
  mkdirSync(folder);
  return folder;
}
