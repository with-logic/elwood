/**
 * macOS clipboard save / set-image / restore for Codex image attachment. Codex
 * ingests an interactive image only from the OS clipboard (it reads `public.tiff`
 * off `NSPasteboard`), so Elwood writes the image there, triggers a paste, then
 * restores the user's prior clipboard TEXT (only text is snapshotted). Async (never blocks the event loop) and
 * Codex-local, since this is Codex/macOS-specific mechanics. Implements PRD §5.3
 * (C-API-46).
 */

import { execFile } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { elwoodError } from "../../core/errors.ts";
import { currentPlatform } from "../../runtime/seams.ts";

const run = promisify(execFile);

const OSASCRIPT = "/usr/bin/osascript";
const PBPASTE = "/usr/bin/pbpaste";
const PBCOPY = "/usr/bin/pbcopy";

// JXA hosting AppKit: load the file as an NSImage and lay it on the pasteboard
// with writeObjects, which writes the canonical `public.tiff` representation the
// `arboard` reader Codex uses expects. A bare JS array becomes an NSDictionary
// under the bridge and is rejected, so the image is wrapped in a real NSArray.
const SET_IMAGE_JXA =
  'function run(argv){ObjC.import("AppKit");' +
  "var first;for(var i=0;i<argv.length;i++){" +
  "var img=$.NSImage.alloc.initWithContentsOfFile(argv[i]);" +
  'if(!img||img.isNil())return "invalid:"+i;' +
  "if(i===0)first=img;}" +
  "var pb=$.NSPasteboard.generalPasteboard;pb.clearContents;" +
  "if(!pb.writeObjects($.NSArray.arrayWithObject(first)))" +
  'throw new Error("clipboard write failed");return "ok";}';

/** Canonical, content-free copy for the clipboard-restore-failed warning (C-API-46). */
export const CLIPBOARD_RESTORE_FAILED_MESSAGE =
  "Elwood could not restore the clipboard after attaching an image.";

/** True only on macOS, where the NSPasteboard-backed attach path is available. */
export function clipboardImageSupported(): boolean {
  return currentPlatform() === "darwin";
}

/**
 * The current clipboard text. Rejects with `image_attach_failed` when `pbpaste`
 * fails, so the caller can abort BEFORE mutating the clipboard rather than later
 * "restoring" an empty string over the user's real clipboard (C-API-46).
 */
export async function snapshotClipboardText(): Promise<string> {
  try {
    const { stdout } = await run(PBPASTE, [], { timeout: 5_000, encoding: "utf8" });
    return stdout;
  } catch (error) {
    throw elwoodError("image_attach_failed", "Could not read the clipboard.", {
      cause: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Restores clipboard text captured by `snapshotClipboardText` (best-effort).
 * Returns whether the restore succeeded, so the caller can surface a content-free
 * warning if the user's prior clipboard may have been lost (C-API-46).
 */
export async function restoreClipboardText(text: string): Promise<boolean> {
  try {
    // `spawn` throws synchronously for some launch failures (e.g. E2BIG): no
    // child exists then, so the restore simply failed and the caller must warn.
    const child = run(PBCOPY, [], { timeout: 5_000 });
    // Own both failures and their completion: a broken stdin must not release
    // the clipboard lock while pbcopy can still mutate the shared pasteboard.
    const settled = await Promise.allSettled([
      child,
      pipeline(Readable.from([text]), child.child.stdin!),
    ]);
    return settled.every((result) => result.status === "fulfilled");
  } catch {
    return false;
  }
}

/**
 * Load all supplied paths before touching the clipboard, then place only the first.
 * The script reports a failed load by index. A process error may follow mutation
 * and cannot establish an untouched clipboard (C-API-44/46).
 */
export async function setClipboardImage(
  path: string,
  checkAlso: readonly string[] = [],
  batchIndex = 0,
): Promise<void> {
  const paths = [path, ...checkAlso];
  let output: string;
  try {
    const result = await run(OSASCRIPT, ["-l", "JavaScript", "-e", SET_IMAGE_JXA, ...paths], {
      timeout: 10_000,
    });
    output = result.stdout.trim();
  } catch (error) {
    // execFile errors can contain the script and all image paths.
    const timedOut = error instanceof Error && "killed" in error && error.killed === true;
    const message = timedOut
      ? "Placing the image on the clipboard timed out."
      : "Could not place image on clipboard.";
    throw elwoodError("image_attach_failed", message, { path });
  }
  if (output === "ok") return;
  const invalid = /^invalid:(\d+)$/.exec(output);
  const offset = invalid ? Number(invalid[1]) : -1;
  const failed = paths[offset];
  if (failed) {
    const position = batchIndex + offset + 1;
    throw elwoodError(
      "invalid_image",
      `Could not load image ${position} (${failed}). Check or replace the file.`,
      { path: failed },
    );
  }
  throw elwoodError("image_attach_failed", "Could not confirm the clipboard image.", { path });
}
