/** Native input-target checks and render subscriptions (C-API-76/80). */
import { expect, onTestFinished, test, vi } from "vitest";
import { bindLiveInputTarget } from "../../src/runtime/session/live-input-target.ts";
import { subscribeRender } from "../../src/terminal/cursor.ts";
import {
  attachPtyTerminal,
  createHeadlessTerminal,
  type ElwoodTerminal,
} from "../../src/terminal/headless.ts";
import { FakePty } from "../helpers/fake-pty.ts";

function fixture(terminal: ElwoodTerminal, closing: AbortController, stagedFrame = () => false) {
  const blocked = vi.fn(() => false);
  const target = bindLiveInputTarget({
    terminal,
    closing: closing.signal,
    composer: () => ({
      emptyFrame: () => undefined,
      stagedFrame,
      imageChipCount: () => undefined,
      prepareStaged: () => () => false,
    }),
    isInputBlocked: blocked,
    hasOwnedHold: () => false,
    hasReachedReadiness: () => true,
    warn: vi.fn(),
  });
  return { target, blocked };
}

test("C-API-76 a render notification queued before close cannot classify input afterward", async () => {
  const terminal = createHeadlessTerminal({ cols: 80, rows: 20 }, () => {});
  const closing = new AbortController();
  const { target, blocked } = fixture(terminal, closing);
  const pending = Promise.withResolvers<void>();
  const watching = target.watch(undefined, () => pending.promise);
  const off = subscribeRender(terminal, () => closing.abort());
  try {
    expect(blocked).toHaveBeenCalledOnce();
    await terminal.writeOutput("Render notification");
    expect(closing.signal.aborted).toBe(true);
    expect(blocked).toHaveBeenCalledOnce();
  } finally {
    off();
    pending.resolve();
    await watching;
    terminal.dispose();
  }
});

test("C-API-80 a clearance check leaves staged draft parsing to input verification", async () => {
  const size = { cols: 80, rows: 20 };
  const pty = new FakePty({ command: "fixture", args: [], cwd: ".", env: {}, size });
  const terminal = attachPtyTerminal(size, pty, () => {});
  const closing = new AbortController();
  onTestFinished(() => {
    closing.abort();
    terminal.dispose();
  });
  const stagedFrame = vi.fn(() => true);
  const { target } = fixture(terminal, closing, stagedFrame);
  pty.emitData("› [Image #1]");
  await terminal.settled();
  expect(target.isEmpty()).toBe(false);
  expect(stagedFrame).not.toHaveBeenCalled();
  expect(target.blocked()).toBe(false);
  expect(target.blocked()).toBe(false);
  expect(stagedFrame).toHaveBeenCalledOnce();
});
