/**
 * Autotrust's launch-folder check against the launch evidence a Codex session captured: a
 * repository root named for a launch in its subfolder is answered, unavailable evidence hands
 * the prompt to a person with one `autotrust_unverified` warning, and a retry of an answer
 * already in flight writes nothing into a prompt the check does not admit (PRD §5.4, §5.7,
 * C-TRUST-02).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import * as preflight from "../../src/codex/preflight.ts";
import * as launchEvidence from "../../src/codex/workspace-trust/launch-evidence.ts";
import { retryMs } from "../../src/core/trust/step.ts";
import type { ElwoodWarningEvent } from "../../src/index.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { resetFakes, startAutotrustCodex, tempDir } from "./helpers.ts";
import { clear, folderAccess175, folderAccessFor, physicalPath } from "./launch-trust-frames.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
});

const repositoryNote =
  "Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:";

async function launch(cwd = tempDir()) {
  const started = await startAutotrustCodex(cwd);
  const warnings: ElwoodWarningEvent[] = [];
  started.session.on("warning", (warning) => warnings.push(warning));
  const unverified = () => warnings.filter(({ code }) => code === "autotrust_unverified");
  return { ...started, unverified };
}

test.each([
  ["its own repository", (repo: string) => repo, ["1\r"], "ready"],
  ["another repository", () => physicalPath(tempDir()), [], "blocked"],
] as const)("C-TRUST-02 a launch in a repository subfolder trusting %s", async (_, root, writes, status) => {
  const repo = physicalPath(tempDir());
  execFileSync("git", ["init", "-q", repo]);
  const cwd = join(repo, "child");
  mkdirSync(cwd);
  const { session, pty, unverified } = await launch(cwd);
  pty.emitData(clear + tty(folderAccess175(100, root(repo), repositoryNote)));
  await expect
    .poll(() => [pty.writes, session.status === "blocked" ? "blocked" : "ready"])
    .toEqual([writes, status]);
  // Evidence was available, so a declined prompt is no unverified answer.
  expect(unverified()).toEqual([]);
});

/**
 * The launch waits on its capability probe anyway, so evidence capture keeps its evidence until
 * that probe settles, past its own 500 ms bound (`boundedTrustEvidence`). The launch must hand
 * it that very probe.
 */
test("C-TRUST-02 a launch hands evidence capture the capability probe it waits on", async () => {
  const probes: Promise<unknown>[] = [];
  const detect = preflight.detectCodexCliCapabilities;
  vi.spyOn(preflight, "detectCodexCliCapabilities").mockImplementation((...args) => {
    const probe = detect(...args);
    probes.push(probe);
    return probe;
  });
  const capture = vi.spyOn(launchEvidence, "captureStartupTrustEvidence");
  await launch();
  expect(probes).toHaveLength(1);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(capture.mock.calls[0]?.[1]).toBe(probes[0]);
});

test("C-TRUST-02 without launch evidence a complete prompt is held, with one content-free warning", async () => {
  vi.spyOn(launchEvidence, "captureStartupTrustEvidence").mockResolvedValue(undefined);
  const { cwd, session, pty, unverified } = await launch();
  pty.emitData(clear + tty(folderAccessFor(cwd)));
  await expect.poll(() => session.status).toBe("blocked");
  pty.emitData(clear + tty(folderAccess175(100, physicalPath(cwd))));
  await session.terminal.settled();
  expect(pty.writes).toEqual([]);
  expect(unverified()).toEqual([
    {
      elwoodSessionId: session.elwoodSessionId,
      agent: "codex",
      source: "lifecycle",
      code: "autotrust_unverified",
      severity: "warning",
      message: expect.not.stringContaining(cwd),
      raw: "autotrust_unverified",
    },
  ]);
});

test("C-TRUST-02 a prompt naming another folder after an answer reports that answer nowhere", async () => {
  const { cwd, session, pty } = await launch();
  const activity: string[] = [];
  session.on("activity", (event) => activity.push(`${event.kind}:${event.label}`));
  pty.emitData(clear + tty(folderAccess175(100, physicalPath(cwd))));
  await expect.poll(() => pty.writes).toEqual(["1\r"]);
  pty.emitData(clear + tty(folderAccessFor(tempDir())));
  await expect.poll(() => session.status).toBe("blocked");
  await session.terminal.settled();
  // A prompt the check declined is no proof Codex took the earlier answer.
  expect(pty.writes).toEqual(["1\r"]);
  expect(activity).toContain("attention:codex-workspace_trust-prompt");
  expect(activity).not.toContain("startup_prompt:workspace_trust");
});

/** The same prompt naming no folder, as Codex draws it while the path row is still painting. */
const namingNoFolder = (cwd: string): string =>
  folderAccessFor(cwd)
    .split("\n")
    .filter((line) => line.trim() !== physicalPath(cwd))
    .join("\n");

test.each([
  // The control: the retry runs within the advanced time, and types Enter alone.
  [
    "still naming the launch folder",
    (cwd: string) => folderAccess175(100, physicalPath(cwd)),
    true,
  ],
  ["naming no folder", namingNoFolder, false],
  // A path exactly filling its row ends no row, so the check cannot read it as complete.
  [
    "naming another folder that fills its row",
    () => folderAccess175(100, `/${"o".repeat(95)}`),
    false,
  ],
] as const)("C-TRUST-02 an answer's retry into the same prompt %s", async (_, next, retried) => {
  const { cwd, pty } = await launch();
  // Fake timers drive the retry interval, so the retry decision has run when writes are read.
  vi.useFakeTimers();
  pty.emitData(clear + tty(folderAccess175(100, physicalPath(cwd))));
  await vi.advanceTimersByTimeAsync(50);
  expect(pty.writes).toEqual(["1\r"]);
  pty.emitData(clear + tty(next(cwd)));
  await vi.advanceTimersByTimeAsync(retryMs * 4);
  const retries = pty.writes.slice(1);
  expect([retries.length > 0, retries.every((input) => input === "\r")]).toEqual([retried, true]);
});
