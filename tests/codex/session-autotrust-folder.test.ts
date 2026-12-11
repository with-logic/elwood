/**
 * Under `autotrust`, a Codex session launched outside a Git repository answers its workspace
 * prompt only for its own launch folder, at any width its path wraps to, and holds a complete
 * prompt naming another folder for a person. A prompt naming none gets no key and is held at
 * the trust deadline (PRD §5.4, C-TRUST-02). The repository-root target is covered in
 * `session-autotrust-launch-evidence.test.ts`.
 */
import { afterEach, expect, test, vi } from "vitest";
import { gateBudgetMs } from "../../src/core/trust/deadline.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { resetFakes, startAutotrustCodex, tempDir } from "./helpers.ts";
import {
  clear,
  directoryTrustFor,
  folderAccess175,
  folderAccessFor,
  launchFolderOfLength,
  legacyTrustFor,
  physicalPath,
} from "./launch-trust-frames.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});

const launch = (cols = 100, cwd = tempDir()) => startAutotrustCodex(cwd, cols);

/** Codex's path rows are `cols − 4` wide, so a 90-character path takes one, two and three. */
test.each([
  [100, 1],
  [70, 2],
  [40, 3],
] as const)("C-TRUST-02 at %i columns the launch folder's Folder access is answered over %i rows", async (cols, rows) => {
  const { cwd, session, pty } = await launch(cols, launchFolderOfLength(90));
  expect(Math.ceil(physicalPath(cwd).length / (cols - 4))).toBe(rows);
  pty.emitData(clear + tty(folderAccess175(cols, physicalPath(cwd))));
  await expect.poll(() => pty.writes).toEqual(["1\r"]);
  expect(session.status).not.toBe("blocked");
});

/**
 * A path row is full when its last cell before Codex's two-cell margin is not blank. A launch
 * path that fills its last row exactly looks like one continuing on a row Codex did not draw.
 */
test.each([
  [100, 1],
  [70, 2],
  [40, 3],
] as const)("C-TRUST-02 at %i columns a %i-row launch path one cell short of full is answered, a full one held", async (cols, rows) => {
  const full = rows * (cols - 4);
  const short = await launch(cols, launchFolderOfLength(full - 1));
  short.pty.emitData(clear + tty(folderAccess175(cols, physicalPath(short.cwd))));
  await expect.poll(() => short.pty.writes).toEqual(["1\r"]);
  await short.session.teardown();
  const filled = await launch(cols, launchFolderOfLength(full));
  vi.useFakeTimers();
  filled.pty.emitData(clear + tty(folderAccess175(cols, physicalPath(filled.cwd))));
  await vi.advanceTimersByTimeAsync(gateBudgetMs + 100);
  expect([filled.pty.writes, filled.session.status]).toEqual([[], "blocked"]);
});

test.each([
  ["0.175.0 Folder access", (other: string) => folderAccess175(100, physicalPath(other))],
  ["0.164.0 Folder access", (other: string) => folderAccessFor(other)],
  ["legacy prompt", (other: string) => legacyTrustFor(other)],
])("C-TRUST-02 a complete %s naming another folder is held for a person", async (_, draw) => {
  const { session, pty } = await launch();
  pty.emitData(clear + tty(draw(tempDir())));
  await expect.poll(() => session.status).toBe("blocked");
  await session.terminal.settled();
  expect(pty.writes).toEqual([]);
});

test("C-TRUST-02 a Folder access naming no folder gets no key and is held at the deadline", async () => {
  const { cwd, session, pty } = await launch();
  vi.useFakeTimers();
  const warnings = vi.fn();
  session.on("warning", warnings);
  const named = folderAccessFor(cwd).split("\n");
  const noFolder = named.filter((line) => line.trim() !== physicalPath(cwd)).join("\n");
  pty.emitData(clear + tty(noFolder));
  await vi.advanceTimersByTimeAsync(gateBudgetMs - 100);
  expect(pty.writes).toEqual([]);
  expect(session.status).not.toBe("blocked");
  await vi.advanceTimersByTimeAsync(200);
  expect([pty.writes, session.status]).toEqual([[], "blocked"]);
  expect(warnings).not.toHaveBeenCalledWith(
    expect.objectContaining({ code: "autotrust_unverified" }),
  );
});

test.each([
  [
    "changed option numbers",
    (frame: string) => frame.replace("1. Yes", "3. Yes").replace("2. No", "4. No"),
    "trust_prompt_wording",
  ],
  [
    "missing affirmative option",
    (frame: string) => frame.replace("› 1. Yes, continue\n", ""),
    "trust_affirmative_option",
  ],
] as const)("C-ATTN-15 Codex warns once for a workspace gate with %s", async (_case, mutate, check) => {
  const { cwd, session, pty } = await launch();
  const warnings = vi.fn();
  session.on("warning", warnings);
  const changed = mutate(directoryTrustFor(cwd));
  vi.useFakeTimers();
  pty.emitData(clear + tty(changed));
  await vi.advanceTimersByTimeAsync(gateBudgetMs - 100);
  expect(warnings).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(200);
  pty.emitData(clear + tty(changed));
  await vi.advanceTimersByTimeAsync(gateBudgetMs);
  expect([pty.writes, session.status]).toEqual([[], "blocked"]);
  expect(warnings).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      code: "autotrust_unverified",
      check,
      label: "workspace_trust",
    }),
  );
});
