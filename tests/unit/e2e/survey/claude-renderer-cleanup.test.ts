/** Keep the renderer proof's private config intact on failure and away from a live child (C-E2E-23). */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import type { ClaudeSessionApi, ElwoodScreen } from "../../../../src/index.ts";
import { verifyClaudeRenderer } from "../../../e2e/canary/claude-renderer.ts";
import type { keepClaudeHomes } from "../../../e2e/claude-home.ts";
import type { cleanup } from "../../../e2e/helpers.ts";
import { parseSeen, runChild } from "../../../helpers/claude-home-child.ts";
import { tempDir } from "../../../helpers/tmp.ts";

const mocks = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return {
    home: mkdtempSync(join(tmpdir(), "elwood-renderer-")),
    cleanup: vi.fn<typeof cleanup>(),
    keepHomes: vi.fn<typeof keepClaudeHomes>(),
    waitForStatus: vi.fn<ClaudeSessionApi["waitForStatus"]>(),
    readScreen: vi.fn<ClaudeSessionApi["readScreen"]>(),
  };
});
vi.mock("../../../e2e/claude-home.ts", () => ({
  defaultClaudeConfigDir: mocks.home,
  keepClaudeHomes: mocks.keepHomes,
}));
vi.mock("../../../e2e/helpers.ts", () => ({
  makeProject: () => ({ cwd: project, stateDir: join(project, "state") }),
  cleanup: mocks.cleanup,
  waitFor: async (check: () => unknown) => {
    const outcome = await check();
    if (!outcome) throw new Error("Missing native evidence");
    return outcome;
  },
}));
vi.mock("../../../../src/index.ts", () => ({
  startClaude: () =>
    Promise.resolve({
      waitForStatus: mocks.waitForStatus,
      readScreen: mocks.readScreen,
    }),
}));
vi.mock("node-pty", () => ({
  spawn: (_node: string, args: string[]) => {
    const evidence = args[3];
    if (!evidence) throw new Error("Missing native fixture path");
    writeFileSync(evidence, "123");
    writeFileSync(config, JSON.stringify({ fullscreenBootPending: { "123": {} } }));
    return { onExit: (listener: (status: { signal: number }) => void) => listener({ signal: 9 }) };
  },
}));

const config = join(mocks.home, ".claude.json");
const project = mkdtempSync(join(tmpdir(), "elwood-renderer-project-"));
afterAll(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(mocks.home, { recursive: true, force: true });
});
afterEach(() => vi.unstubAllEnvs());

test.each([
  true,
  false,
])("C-E2E-23 restores private config after a failed renderer only when stop was confirmed (%s)", async (confirmed) => {
  vi.stubEnv("CLAUDE_CONFIG_DIR", mocks.home);
  const original = JSON.stringify({
    projects: { workerSurvey: {} },
    fullscreenBootPending: { survey: {} },
  });
  writeFileSync(config, original);
  mocks.waitForStatus.mockRejectedValue(new Error("native startup failed"));
  mocks.cleanup.mockResolvedValue(confirmed);
  mocks.keepHomes.mockClear();
  const failure = verifyClaudeRenderer("/selected/claude", "off");
  await expect(failure).rejects.toThrow(
    confirmed ? "native startup failed" : "scenario and its session's stop failed",
  );
  expect(readFileSync(config, "utf8") === original).toBe(confirmed);
  expect(mocks.keepHomes).toHaveBeenCalledTimes(confirmed ? 0 : 1);
});

test("C-E2E-23 a stalled screen read reaches the renderer deadline and cleans up the session", async () => {
  vi.useFakeTimers();
  try {
    vi.stubEnv("CLAUDE_CONFIG_DIR", mocks.home);
    writeFileSync(config, "{}");
    writeFileSync(join(project, "credential-variables"), "");
    mocks.waitForStatus.mockResolvedValueOnce("ready");
    mocks.readScreen.mockReturnValueOnce(Promise.withResolvers<ElwoodScreen>().promise);
    mocks.cleanup.mockClear().mockResolvedValueOnce(true);
    const failure = expect(verifyClaudeRenderer("/selected/claude", "off")).rejects.toThrow(
      "Claude did not hold its alternate buffer",
    );
    await vi.advanceTimersByTimeAsync(20_000);
    await failure;
    expect(mocks.readScreen).toHaveBeenCalledOnce();
    expect(mocks.cleanup).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("C-E2E-23 keepClaudeHomes preserves both private directories when the worker exits", () => {
  const env = {
    TMPDIR: tempDir("renderer-tmp-"),
    HOME: tempDir("renderer-home-"),
    CLAUDE_CONFIG_DIR: "",
  };
  const child = runChild(env, { scenario: "keep-homes" });
  expect(child.status, child.stderr).toBe(0);
  const seen = parseSeen(child.stdout);
  expect(statSync(seen.dir).isDirectory()).toBe(true);
  expect(statSync(seen.claudeTemp).isDirectory()).toBe(true);
});
