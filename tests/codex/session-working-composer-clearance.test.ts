/** Preserve Codex guidance drafts across successor text and attachment dispatch (C-API-56). */
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import type { CodexHookEventFor } from "../../src/index.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { codexPickerCurrentMarkerOnly } from "../helpers/model-pickers.ts";
import { paste } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";
import { composer, startWorkingSession } from "./working-composer-fixture.ts";

const clipboard = vi.hoisted(() => ({
  snapshot: vi.fn(() => Promise.resolve("prior")),
  set: vi.fn<(path: string) => Promise<void>>(() => Promise.resolve()),
  restore: vi.fn<(text: string) => Promise<boolean>>(() => Promise.resolve(true)),
}));
vi.mock("../../src/codex/images/clipboard.ts", async (original) => ({
  ...(await original<typeof import("../../src/codex/images/clipboard.ts")>()),
  clipboardImageSupported: () => true,
  snapshotClipboardText: clipboard.snapshot,
  setClipboardImage: clipboard.set,
  restoreClipboardText: clipboard.restore,
}));

async function queueTwoGuidance(h: Awaited<ReturnType<typeof startWorkingSession>>) {
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  const second = h.session.sendGuidance("second");
  const secondSettled = vi.fn();
  void first.catch(() => {});
  void second.then(secondSettled, secondSettled);
  await vi.advanceTimersByTimeAsync(1);
  return { ...h, first, second, secondSettled };
}

async function finishSuccessor(h: Awaited<ReturnType<typeof queueTwoGuidance>>) {
  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(50);
  await h.paint(composer({ draft: "second" }));
  await vi.advanceTimersByTimeAsync(150);
  await h.second;
}

test("C-API-56 a successor cannot paste over a still-staged working draft", async () => {
  const h = await queueTwoGuidance(await startWorkingSession());
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await h.first;
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  expect(h.secondSettled).not.toHaveBeenCalled();
  await finishSuccessor(h);
  expect(h.writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
});

test("C-API-56 spinner and title updates cannot submit a draft that has never painted", async () => {
  const h = await queueTwoGuidance(await startWorkingSession());
  await h.draw("\x1b[1;1H◦ Working (8s • esc to interrupt)\x1b[3;3H");
  await h.draw("\x1b]0;⠙ Run shell probe | project\x07");
  await vi.advanceTimersByTimeAsync(300);
  expect(h.writes()).toEqual([paste("first")]);
  expect(h.secondSettled).not.toHaveBeenCalled();
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await h.first;
  await h.draw("\x1b]0;⠙ Run shell probe | project\x07");
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  expect(h.secondSettled).not.toHaveBeenCalled();
  await finishSuccessor(h);
  expect(h.writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
});

test("C-API-37 an approval appearing after paste holds Enter until the draft reappears", async () => {
  const h = await queueTwoGuidance(await startWorkingSession());
  await h.paint(composer({ draft: "first" }));
  await h.paint(
    "\x1b[2J\x1b[HWould you like to run the following command?\r\n› 1. Yes\r\n  2. No\r\nPress enter to confirm or esc to cancel",
  );
  await vi.advanceTimersByTimeAsync(500);
  expect(h.session.status).toBe("blocked");
  expect(h.writes()).toEqual([paste("first")]);
  expect(h.secondSettled).not.toHaveBeenCalled();

  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await h.first;
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  await finishSuccessor(h);
});

test("C-API-56 a Stop during paste settlement cannot bypass the working draft fence", async () => {
  const running = await startWorkingSession();
  const hook = { session_id: "codex-1", turn_id: "anchor", cwd: running.cwd };
  await ptys[0]!.dispatchHook(running.session.elwoodSessionId, {
    ...hook,
    hook_event_name: "UserPromptSubmit",
    prompt: "Run shell probe",
  } satisfies CodexHookEventFor<"UserPromptSubmit">);
  const h = await queueTwoGuidance(running);
  await h.paint(composer({ draft: "first" }));
  expect(h.session.status).toBe("running");
  await ptys[0]!.dispatchHook(h.session.elwoodSessionId, {
    ...hook,
    hook_event_name: "Stop",
    stop_hook_active: false,
  } satisfies CodexHookEventFor<"Stop">);
  expect(h.session.status).toBe("ready");
  await vi.advanceTimersByTimeAsync(150);
  await h.first;
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  expect(h.secondSettled).not.toHaveBeenCalled();
  await finishSuccessor(h);
  expect(h.writes()).toEqual([paste("first"), "\r", paste("second"), "\r"]);
});

test.each([
  "caption",
  "caption\n\nlast",
  "caption\r\rlast",
  "",
])("C-API-56 a successor attachment waits before writing (%j)", async (caption) => {
  vi.clearAllMocks();
  const h = await startWorkingSession();
  const path = fileURLToPath(new URL("../fixtures/sample.png", import.meta.url));
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((data) => {
    write(data);
    if (data === "\x16") pty.emitData(composer({ draft: "[Image #1]" }));
    if (caption && data === paste(caption))
      pty.emitData(composer({ draft: `[Image #1] ${caption}` }));
  });
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  const second = h.session.sendGuidance(caption, { images: [{ path }] });
  const settled = vi.fn();
  void first.catch(() => {});
  void second.then(settled, settled);
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await vi.advanceTimersByTimeAsync(500);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  expect(clipboard.snapshot).not.toHaveBeenCalled();
  expect(clipboard.set).not.toHaveBeenCalled();
  expect(settled).not.toHaveBeenCalled();

  await h.paint(composer());
  await vi.waitFor(
    () => expect(h.writes()).toEqual([paste("first"), "\r", "\x16", paste(caption), "\r"]),
    { timeout: 10_000 },
  );
  await second;
  expect(clipboard.snapshot).toHaveBeenCalledOnce();
  expect(clipboard.set).toHaveBeenCalledOnce();
  expect(clipboard.restore).toHaveBeenCalledExactlyOnceWith("prior");
});

test("C-API-56 a queued model picker waits for the guidance draft to clear", async () => {
  const h = await startWorkingSession();
  await h.paint(composer());
  const first = h.session.sendGuidance("first");
  void first.catch(() => {});
  await vi.advanceTimersByTimeAsync(1);
  await h.paint(composer({ draft: "first" }));

  const listing = h.session.listModels({ timeoutMs: 5_000 });
  const settled = vi.fn();
  void listing.then(settled, settled);
  await vi.advanceTimersByTimeAsync(150);
  await first;
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\r"]);
  expect(settled).not.toHaveBeenCalled();

  await h.paint(composer());
  await vi.advanceTimersByTimeAsync(200);
  expect(h.writes()).toEqual([paste("first"), "\r", "/model", "\r"]);
  await h.paint(codexPickerCurrentMarkerOnly.replaceAll("\n", "\r\n"));
  await vi.advanceTimersByTimeAsync(100);
  expect(h.writes()).toEqual([paste("first"), "\r", "/model", "\r", "\x1b"]);
  await h.paint(
    nativeFrameOutput({
      text: "› Ask Codex to do anything\n\n  GPT-6-Luna low · /project",
      title: "project",
      cursorX: 2,
      cursorY: 0,
      visible: true,
    }),
  );
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(await listing).toHaveLength(4);
});
