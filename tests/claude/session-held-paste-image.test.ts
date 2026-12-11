/** The Claude session carries an owned attachment through held Enter (C-API-44/56). */
import { fileURLToPath } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { permissionScreen } from "../fixtures/offer-frames.ts";
import { createFacadeFixture, nativeHooks, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { esc, idle, pill, staged } from "./session-held-paste-fixture.ts";

afterEach(() => {
  vi.useRealTimers();
  resetAdapters();
});

test("C-API-56 a verified Escape preserves the original image-and-text draft", async () => {
  const { helper, cwd, facade } = createFacadeFixture("claude", {
    initialSize: { cols: staged.cols, rows: staged.rows },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
  const attachment = `\x1b[200~${path}\x1b[201~`;
  const caption = "Describe the image.";
  const textPaste = `\x1b[200~${caption}\x1b[201~`;
  const imageFrame = (draft: string) =>
    nativeFrameOutput({
      ...staged,
      text: staged.text.replace(pill, draft),
      cursorX: draft.length + 2,
    });
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data === attachment) pty.emitData(imageFrame("[Image #1]"));
    if (data === textPaste) pty.emitData(permissionScreen);
  });

  try {
    await nativeHooks("claude", live, cwd, pty).ready();
    pty.emitData(idle);
    await live.terminal.settled();
    vi.useFakeTimers();
    const sending = live.sendPrompt(caption, { images: [{ path }] });
    void sending.catch(() => undefined);
    await vi.waitFor(() => expect(pty.writes).toEqual([attachment, textPaste]));
    await vi.advanceTimersByTimeAsync(300);
    expect(pty.writes).toEqual([attachment, textPaste]);
    expect(live.status).toBe("blocked");

    await live.sendKeys(esc);
    pty.emitData(imageFrame(`[Image #1] ${caption}`));
    await vi.advanceTimersByTimeAsync(300);
    await sending;
    expect(pty.writes).toEqual([attachment, textPaste, esc, "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
  }
});
