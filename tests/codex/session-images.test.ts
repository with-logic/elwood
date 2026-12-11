/**
 * Conformance tests for Codex image attachment through a real session (PRD §5.3,
 * C-API-44/46): a message with images drives Ctrl+V per image before the text.
 * The macOS clipboard is STUBBED so the default suite never mutates the global
 * clipboard (which would flake under parallel test files); the real NSPasteboard
 * round-trip is exercised by the serial e2e (C-E2E-13).
 */

import { join } from "node:path";
import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type { ElwoodActivityEvent } from "../../src/index.ts";
import { codexSmallComposer, codexTty } from "../fixtures/trust-composer.ts";

const clip = {
  set: [] as string[],
  restored: [] as string[],
  restoreOk: true,
  afterRestore: undefined as (() => Promise<void>) | undefined,
};
vi.mock("../../src/codex/images/clipboard.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/codex/images/clipboard.ts")>()), // the real message constant
  clipboardImageSupported: () => true,
  snapshotClipboardText: () => Promise.resolve("prior"),
  restoreClipboardText: async (t: string) => {
    clip.restored.push(t);
    await clip.afterRestore?.();
    return clip.restoreOk;
  },
  setClipboardImage: (p: string) => {
    clip.set.push(p);
    return Promise.resolve();
  },
}));

const { startCodex } = await import("../../src/index.ts");
const { becomeReady, installFakes, ptys, resetFakes, tempDir } = await import("./helpers.ts");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ESC = String.fromCharCode(27);
const CTRL_V = String.fromCharCode(22);
const paste = (t: string) => `${ESC}[200~${t}${ESC}[201~`;

afterEach(() => {
  resetFakes();
  clip.set = [];
  clip.restored = [];
  clip.restoreOk = true;
  clip.afterRestore = undefined;
});

function paintComposer(marker: "›" | "»" = "›", draft?: string): void {
  const frame = codexSmallComposer.replace(
    "› Ask Codex to do anything",
    `${marker} ${draft ?? "Ask Codex to do anything"}`,
  );
  const row = frame.split("\n").findLastIndex((line) => line.startsWith(marker));
  const column = draft ? draft.length + 3 : 3;
  ptys[0]!.emitData(`\x1b[2J\x1b[H${frame.replaceAll("\n", "\r\n")}\x1b[${row + 1};${column}H`);
}

/** Replay the native chip paint after Ctrl+V. */
function driveChip(marker: "›" | "»" = "›"): void {
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  const watcher = vi.spyOn(pty, "write").mockImplementation((input) => {
    write(input);
    if (input === CTRL_V) paintComposer(marker, "[Image #1]");
  });
  onTestFinished(() => watcher.mockRestore());
  paintComposer(marker);
}

test("C-API-70 image-bearing sends report a matching hook as native-only", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({ cwd });
  onTestFinished(() => session.teardown());
  const pty = ptys[0]!;
  await becomeReady(session.elwoodSessionId, cwd, { session_id: "codex-1" });
  const messages: ElwoodActivityEvent[] = [];
  session.on("activity", (event) => {
    if (event.kind === "user_message") messages.push(event);
  });
  // Even if the native image chip is no longer shown once attachment finishes,
  // the subsequent empty-looking composer must not authorize API correlation.
  clip.afterRestore = async () => {
    pty.emitData(`\x1b[2J\x1b[H${codexTty(codexSmallComposer)}`);
    await session.terminal.settled();
  };
  driveChip();
  await session.sendMessage(" caption ", {
    sendId: "image-caller-id",
    images: [{ data: PNG, format: "png" }],
  });
  expect(pty.writes).toEqual([CTRL_V, paste(" caption "), "\r"]);
  await pty.dispatchHook(session.elwoodSessionId, {
    cwd,
    session_id: "codex-1",
    hook_event_name: "UserPromptSubmit",
    prompt: "caption",
    turn_id: "image-turn",
  });
  expect(messages).toMatchObject([
    { text: "caption", turnId: "image-turn", raw: { prompt: "caption" } },
  ]);
  for (const field of ["sendId", "nativePrompt", "promptProvenance"])
    expect(messages[0]).not.toHaveProperty(field);
});

describe("CodexSessionApi image attachment (C-API-44/46)", () => {
  for (const [method, marker] of [
    ["sendMessage", "›"],
    ["sendPrompt", "›"],
    ["sendGuidance", "›"],
    ["sendMessage", "»"],
    ["sendPrompt", "»"],
    ["sendGuidance", "»"],
  ] as const) {
    test(`C-API-46 ${method} ${marker} sets the image, sends Ctrl+V, then the text`, async () => {
      const cwd = tempDir();
      installFakes();
      const img = join(cwd, "shot.png");
      const { writeFileSync } = await import("node:fs");
      writeFileSync(img, PNG);
      const session = await startCodex({
        cwd,
        reasoningEffort: marker === "»" ? "ultra" : "medium",
      });
      const queued = session[method]("describe", { images: [{ path: img }] });
      await becomeReady(session.elwoodSessionId, cwd);
      driveChip(marker);
      await queued;
      expect(clip.set).toHaveLength(1);
      expect(ptys[0]!.writes[0]).toBe(CTRL_V);
      expect(ptys[0]!.writes.indexOf(paste("describe"))).toBeGreaterThan(0);
      expect(clip.restored).toEqual(["prior"]); // prior clipboard restored
    });
  }

  test("C-API-44 an unreadable image rejects the whole submission", async () => {
    const cwd = tempDir();
    installFakes();
    const session = await startCodex({ cwd });
    const promise = session.sendMessage("x", { images: [{ path: join(cwd, "missing.png") }] });
    // Attach the rejection handler BEFORE driving readiness (validation rejects at
    // dispatch), so the rejection is never momentarily unhandled.
    const settled = expect(promise).rejects.toMatchObject({ code: "invalid_image" });
    paintComposer();
    await becomeReady(session.elwoodSessionId, cwd);
    await settled;
    expect(ptys[0]!.writes).toEqual([]);
    expect(clip.set).toEqual([]); // never touched the clipboard
  });

  test("C-API-46 records a content-free clipboard_restore_failed warning on restore failure", async () => {
    clip.restoreOk = false;
    const cwd = tempDir();
    installFakes();
    const img = join(cwd, "shot.png");
    const { writeFileSync } = await import("node:fs");
    writeFileSync(img, PNG);
    const session = await startCodex({ cwd });
    const warnings: { code: string; raw: string }[] = [];
    session.on("warning", (event) => warnings.push(event));
    const queued = session.sendMessage("describe", { images: [{ path: img }] });
    await becomeReady(session.elwoodSessionId, cwd);
    driveChip();
    await queued;
    const warning = warnings.find((w) => w.code === "clipboard_restore_failed");
    expect(warning).toBeDefined();
    expect(warning?.raw).toBe("clipboard_restore_failed"); // content-free, no clipboard data
  });
});
