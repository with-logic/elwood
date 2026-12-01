/** A loopback fixture retains its scratch until native exit is confirmed (PRD §12). */
import { existsSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { closeClaudeLoopback } from "../e2e/claude-loopback-cleanup.ts";
import { tempDir } from "../helpers/tmp.ts";

test.each([
  "session",
  "PTY",
])("loopback close retains scratch when %s shutdown is unconfirmed", async (stage) => {
  const root = tempDir("loopback-close-unconfirmed-");
  const failure = new Error("Exit unconfirmed");
  const stopSession = vi.fn(() => {
    if (stage === "session") throw failure;
  });
  const confirmPtyExit = vi.fn(() => {
    if (stage === "PTY") throw failure;
  });
  const release = vi.fn();
  await expect(
    closeClaudeLoopback(root, stopSession, confirmPtyExit, [release]),
  ).rejects.toMatchObject({
    cause: failure,
  });
  expect(stopSession).toHaveBeenCalledOnce();
  expect(confirmPtyExit).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
  expect(existsSync(root)).toBe(true);
});

test("loopback close removes scratch after both shutdown checks", async () => {
  const root = tempDir("loopback-close-confirmed-");
  const release = vi.fn();
  await closeClaudeLoopback(
    root,
    () => {},
    () => {},
    [release],
  );
  expect(release).toHaveBeenCalledOnce();
  expect(existsSync(root)).toBe(false);
});
