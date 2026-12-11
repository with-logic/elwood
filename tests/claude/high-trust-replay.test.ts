/** Replay fresh Claude high-trust startup and verify the posture saved for resume (C-E2E-16). */
import { expect, test, vi } from "vitest";
import { readSessionRecord } from "../../src/state/store.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { start } from "./backstop-harness.ts";
import { tempDir } from "./helpers.ts";

const bypass = capturedFrame("claude-2.1.310/bypass-permissions-100").trimEnd();
const selected = bypass
  .replace("  ❯ No, exit", "    No, exit")
  .replace("    Yes, I accept", "  ❯ Yes, I accept");
const composer = readNativeInputFrame(
  new URL("../fixtures/claude-2.1.310/mode-footers/plain-bypass-permissions.json", import.meta.url),
);
const select = "\u001b[H\u001b[B";

test("C-E2E-16 a fresh highTrust Claude answers the bypass prompt once and persists its mode", async () => {
  const stateDir = tempDir();
  const { session, paint, draw, writes, activities, statuses } = await start({
    stateDir,
    highTrust: true,
    autotrust: true,
    initialSize: { cols: 100, rows: 40 },
  });
  await paint(bypass);
  await vi.advanceTimersByTimeAsync(50);
  expect(writes()).toEqual([select]);
  expect(statuses).not.toContain("ready");
  await paint(selected);
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual([select, `${select}\r`]);
  await draw(nativeFrameOutput(composer));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.status).toBe("ready");
  expect(session.terminal.snapshot().text).toMatch(/bypass permissions on/i);
  expect(session.terminal.snapshot().text).not.toContain("Yes, I accept");
  expect(writes()).toEqual([select, `${select}\r`]);
  expect(activities.filter((e) => e.kind === "startup_prompt").map((e) => e.label)).toEqual([
    "bypass_permissions",
  ]);
  expect(readSessionRecord(stateDir, session.elwoodSessionId).claude.launch?.permissionMode).toBe(
    "bypassPermissions",
  );
});
