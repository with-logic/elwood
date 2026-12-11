/** C-E2E-03 readiness helper reports a failed wait and removes its owned session state. */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { CodexSessionApi } from "../../src/index.ts";
import { startReadyCodex } from "../e2e/codex-ready.ts";
import { codexLaunches } from "../e2e/codex-test-end.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

// keepScratch is needed only on a failed real-process cleanup; importing its live module
// would initialize credential homes in this fake-PTY test.
vi.mock("../e2e/scratch.ts", () => ({}));

afterEach(resetFakes);

test("C-E2E-03 startReadyCodex reports the final screen and cleans up a session that never becomes ready", async () => {
  installFakes();
  const cwd = tempDir();
  const stateDir = join(cwd, ".state");
  const sessionDir = (id: string) => join(stateDir, "sessions", id);
  let started: CodexSessionApi | undefined;
  try {
    const failure = startReadyCodex(
      { cwd, stateDir, sessionDir },
      {
        readyTimeoutMs: 0,
        launches: codexLaunches(),
        onStarted: (session) => {
          started = session;
          expect(existsSync(sessionDir(session.elwoodSessionId))).toBe(true);
          ptys[0]!.emitData("startup error from fixture");
        },
      },
    );
    await expect(failure).rejects.toMatchObject({
      message: expect.stringMatching(
        /^codex did not become ready \(status .*startup error from fixture/s,
      ),
      cause: expect.any(Error),
    });
    expect(started?.status).toBe("torn_down");
    expect(existsSync(sessionDir(started!.elwoodSessionId))).toBe(false);
  } finally {
    await started?.teardown();
  }
});
