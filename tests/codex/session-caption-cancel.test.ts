/** Verify owned cleanup for an image with blank lines in its caption (§5.3, C-API-44/56). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { composerClearKeys } from "../../src/core/input/constants.ts";
import { startCodex } from "../../src/index.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { composer } from "./working-composer-fixture.ts";

const clipboard = vi.hoisted(() => ({ restore: vi.fn(async () => true) }));
vi.mock("../../src/codex/images/clipboard.ts", async (original) => ({
  ...(await original<typeof import("../../src/codex/images/clipboard.ts")>()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: async () => "prior",
  setClipboardImage: async () => {},
  restoreClipboardText: clipboard.restore,
}));
afterEach(resetFakes);

const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
const paintComposer = (draft?: string) =>
  ptys[0]!.emitData(composer({ ...(draft && { draft }), working: false }));
const CTRL_V = "\x16";
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`;

test.each([
  true,
  false,
])("C-API-56 cancel a multiline caption with a visible chip (%s)", async (visible) => {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({ cwd });
  onTestFinished(() => session.teardown());
  await becomeReady(session.elwoodSessionId, cwd);
  const pty = ptys[0]!;
  const abort = new AbortController();
  const caption = "caption\n\nlast";
  const write = pty.write.bind(pty);
  const watcher = vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data === CTRL_V) paintComposer("[Image #1]");
    if (data === paste(caption)) {
      pty.emitData(
        composer({ draft: visible ? `[Image #1] ${caption}` : caption, working: false }),
      );
      abort.abort();
    }
    if (data === composerClearKeys) paintComposer();
  });
  onTestFinished(() => watcher.mockRestore());
  if (!visible)
    clipboard.restore.mockImplementationOnce(async () => {
      paintComposer();
      await session.terminal.settled();
      return true;
    });
  paintComposer();
  const send = session.sendMessage(caption, {
    images: [{ path }],
    signal: abort.signal,
  });
  await expect(send).rejects.toMatchObject({
    code: "submission_aborted",
    details: { dispatchStage: "paste" },
  });
  expect(pty.writes).toEqual([CTRL_V, paste(caption), composerClearKeys]);
});
