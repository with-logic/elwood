/** Keep the renderer proof's private config intact on failure and away from a live child (C-E2E-23). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import { verifyClaudeRenderer } from "../../../e2e/canary/claude-renderer.ts";
import type { cleanup } from "../../../e2e/helpers.ts";

const mocks = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  return {
    home: mkdtempSync(join(tmpdir(), "elwood-renderer-")),
    cleanup: vi.fn<typeof cleanup>(),
    keepHomes: vi.fn(),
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
      waitForStatus: () => Promise.reject(new Error("native startup failed")),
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
  mocks.cleanup.mockResolvedValue(confirmed);
  mocks.keepHomes.mockClear();
  const failure = verifyClaudeRenderer("/selected/claude", "off");
  await expect(failure).rejects.toThrow(
    confirmed ? "native startup failed" : "scenario and its session's stop failed",
  );
  expect(readFileSync(config, "utf8") === original).toBe(confirmed);
  expect(mocks.keepHomes).toHaveBeenCalledTimes(confirmed ? 0 : 1);
});
