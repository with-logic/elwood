/** C-API-44. Count only images on the verified native draft's prompt row. */
import { expect, onTestFinished, test, vi } from "vitest";
import { createClaudeNativeComposerInput } from "../../src/claude/composer/staged-input.ts";
import { createCodexNativeComposerInput } from "../../src/codex/screen/staged-input.ts";
import { createVerifiedImageCountReader } from "../../src/core/images/verified-count.ts";
import type { TerminalSize } from "../../src/index.ts";
import { attachPtyTerminal } from "../../src/terminal/headless.ts";
import { capturedComposer } from "../codex/working-composer-fixture.ts";
import {
  drawnCursorOutput,
  drawnWorkingComposerFrame,
  stagedDraftFrame,
} from "../fixtures/claude-drawn-cursor.ts";
import { nativeFrameOutput } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { FakePty } from "../helpers/fake-pty.ts";

function pane(size: TerminalSize) {
  const pty = new FakePty({ command: "fixture", args: [], cwd: ".", env: {}, size });
  const terminal = attachPtyTerminal(size, pty, () => {});
  onTestFinished(() => terminal.dispose());
  async function paint(data: string) {
    pty.emitData(data);
    await terminal.settled();
  }
  return { terminal, paint, pty };
}

test("C-API-44 Codex distinguishes zero chips from an unknown count with image history", async () => {
  const { terminal, paint, pty } = pane({ cols: 70, rows: 40 });
  const { imageChipCount } = createCodexNativeComposerInput(terminal, () => {});
  const idle = capturedFrame("codex-0.174.0/composer/after-turn-70").trimEnd();
  const history = idle.replace("› Reply", "› [Image #1] Reply");
  const cursorY = idle.split("\n").findLastIndex((row) => row.startsWith("› "));
  const previous = history.split("\n").findIndex((row) => row.startsWith("› [Image #1]"));
  expect(previous).toBeGreaterThanOrEqual(0);
  expect(cursorY).toBeGreaterThan(previous);
  const frame = { text: history, cursorX: 2, cursorY, visible: true, title: "project" };
  await paint(nativeFrameOutput(frame));
  expect(imageChipCount()).toBe(0);
  await paint(nativeFrameOutput({ ...frame, cursorY: previous, cursorX: 12 }));
  expect(imageChipCount()).toBeUndefined();
  const text = history.replace("Ask Codex to do anything", "[Image #1] [Image #2]");
  pty.emitData(nativeFrameOutput({ ...frame, text, cursorX: 23 }));
  expect(imageChipCount()).toBeUndefined();
  await terminal.settled();
  expect(imageChipCount()).toBe(2);
  await paint("\x1b[?25l");
  expect(imageChipCount()).toBeUndefined();
  await paint("\x1b[?25h");
  expect(imageChipCount()).toBe(2);
  await paint("\x1b[35;1HUnfamiliar target");
  expect(imageChipCount()).toBeUndefined();
});

test("C-API-44 Codex counts zero chips in a verified empty working composer", async () => {
  const { terminal, paint } = pane({ cols: 100, rows: 40 });
  const composer = createCodexNativeComposerInput(terminal, () => {});
  await paint(capturedComposer());
  expect(composer.emptyFrame()).toBeUndefined();
  expect(composer.stagedFrame()).toBe(false);
  expect(composer.imageChipCount()).toBe(0);
});

test("C-API-44 Codex uses the adapter's verified prompt when only the caret wraps", async () => {
  const { terminal, paint } = pane({ cols: 100, rows: 40 });
  const { imageChipCount } = createCodexNativeComposerInput(terminal, () => {});
  const draft = `${"x".repeat(86)} [Image #1]`;
  await paint(capturedComposer({ draft, wrappedCaret: true }));
  expect(imageChipCount()).toBe(1);
});

test("C-API-44 Claude counts a chip only on the verified draft at its drawn cursor", async () => {
  const empty = stagedDraftFrame("empty");
  const { terminal, paint } = pane(empty);
  const { imageChipCount } = createClaudeNativeComposerInput(terminal);
  const old = empty.text.replace("\n\n\n\n", "\n❯ [Image #1]\n\n⏺ prior answer\n");
  const previous = old.split("\n").findIndex((row) => row.startsWith("❯ [Image #1]"));
  expect(previous).toBeGreaterThanOrEqual(0);
  await paint(drawnCursorOutput({ ...empty, text: old }));
  expect(imageChipCount()).toBe(0);
  const erased = old.replace("\n❯\n", "\n\n");
  expect(erased).not.toBe(old);
  await paint(drawnCursorOutput({ ...empty, text: erased, cursorY: previous, cursorX: 12 }));
  expect(imageChipCount()).toBeUndefined();
  const live = stagedDraftFrame("one-line");
  const text = live.text.replace("first message", "[Image #1]");
  const image = drawnCursorOutput({ ...live, text, cursorX: 12 });
  await terminal.writeOutput(image);
  expect(imageChipCount()).toBeUndefined();
  await paint(image);
  expect(imageChipCount()).toBe(1);
  await paint(drawnCursorOutput(live));
  expect(imageChipCount()).toBe(0);
  const multiline = stagedDraftFrame("three-lines");
  const quoted = multiline.text.replace("line two", "❯ [Image #1]");
  expect(quoted).not.toBe(multiline.text);
  await paint(drawnCursorOutput({ ...multiline, text: quoted }));
  expect(imageChipCount()).toBe(0);
});

test("C-API-44 Claude counts zero chips in a verified empty working composer", async () => {
  const frame = drawnWorkingComposerFrame("working-empty");
  const { terminal, paint } = pane(frame);
  const composer = createClaudeNativeComposerInput(terminal);
  await paint(drawnCursorOutput(frame));
  expect(composer.emptyFrame()).toBeUndefined();
  expect(composer.stagedFrame()).toBe(false);
  expect(composer.imageChipCount()).toBe(0);
});

test("C-API-44 a settled frame reuses its chip count, including an unknown count", async () => {
  const { terminal, paint } = pane({ cols: 70, rows: 40 });
  const empty = () => undefined;
  const draft = vi.fn<() => string | undefined>().mockReturnValue("❯ [Image #1]");
  const count = createVerifiedImageCountReader(terminal, empty, empty, draft);
  await paint("first");
  expect(count()).toBe(1);
  expect(count()).toBe(1);
  await paint("second");
  draft.mockReturnValue(undefined);
  expect(count()).toBeUndefined();
  expect(count()).toBeUndefined();
  expect(draft).toHaveBeenCalledTimes(2);
});

test("C-API-73 queued draft authority requires received output to finish painting", async () => {
  const { terminal, paint, pty } = pane({ cols: 100, rows: 40 });
  const { queuePrompt } = createCodexNativeComposerInput(terminal, () => {});
  await paint(capturedComposer());
  const queue = queuePrompt("message");
  expect(queue?.stillVisible()).toBe(false);
  pty.emitData(capturedComposer({ draft: "message" }));
  expect(queue?.submissionKey()).toBeUndefined();
  await terminal.settled();
  expect(queue?.submissionKey()).toBe("\t");
});
