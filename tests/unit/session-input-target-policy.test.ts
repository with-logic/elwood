/** Public session facades honor per-send overrides on an unfamiliar startup screen (C-API-76). */
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  ClaudeSession,
  CodexSession,
  SubmissionTimeoutError,
  startOrResumeClaude,
} from "../../src/index.ts";
import {
  createSessionRecord,
  prepareStateDir,
  sessionDir,
  writeSessionRecord,
} from "../../src/state/store.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { claudeComposer, claudeTty, codexTty, tty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

afterEach(() => {
  claude.resetFakes();
  codex.resetFakes();
});

for (const agent of ["claude", "codex"] as const) {
  test.each([
    "default",
    "never",
  ] as const)(`C-API-76 ${agent} facade honors a %s override`, async (override) => {
    const helper = agent === "claude" ? claude : codex;
    helper.installFakes();
    const inputTargetTimeout = override === "default" ? "never" : "default";
    const options = {
      cwd: helper.tempDir(),
      initialSize: agent === "claude" ? { cols: 200, rows: 45 } : { cols: 70, rows: 40 },
      inputTargetTimeout,
      readinessBackstopMs: 20_000,
    } as const;
    const facade = agent === "claude" ? new ClaudeSession(options) : new CodexSession(options);
    try {
      const session = await facade.start();
      const h = await observeBackstopSession(session, () => helper.ptys[0]!);
      await h.paint(tty("Unknown startup target"));
      const expired = facade.sendPrompt(
        "bounded send",
        override === "default" ? { inputTargetTimeout: override } : undefined,
      );
      const retained = facade.sendMessage(
        "retained send",
        override === "never" ? { inputTargetTimeout: override } : undefined,
      );
      const expiredResult = vi.fn();
      const retainedResult = vi.fn();
      void expired.then(expiredResult, expiredResult);
      void retained.then(retainedResult, retainedResult);
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(660_000);
      await vi.advanceTimersByTimeAsync(1);
      expect(expiredResult).toHaveBeenCalledExactlyOnceWith(expect.any(SubmissionTimeoutError));
      expect(expiredResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: "wait_timeout", details: { written: "none" } }),
      );
      expect(retainedResult).not.toHaveBeenCalled();
      expect(h.writes()).toEqual([]);
      const composer =
        agent === "claude"
          ? claudeTty(claudeComposer)
          : codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd());
      await h.paint(composer);
      await vi.advanceTimersByTimeAsync(1_000);
      await retained;
      expect(h.writes()).toEqual(["\x1b[200~retained send\x1b[201~", "\r"]);
    } finally {
      vi.useRealTimers();
      await facade.teardown();
    }
  });
}

test("C-API-76 Claude resume retains an opted-in send until the composer appears", async () => {
  const cwd = claude.tempDir();
  claude.installFakes();
  const stateDir = join(cwd, ".elwood");
  prepareStateDir(stateDir, { cwd });
  const record = createSessionRecord({ cwd, id: "resumable" });
  writeSessionRecord(
    { ...record, claude: { resumeId: "claude-native" } },
    sessionDir(stateDir, "resumable"),
  );
  const { session, resumed } = await startOrResumeClaude({
    cwd,
    elwoodSessionId: "resumable",
    initialSize: { cols: 200, rows: 45 },
    inputTargetTimeout: "never",
  });
  try {
    expect(resumed).toBe(true);
    const h = await observeBackstopSession(session, () => claude.ptys[0]!);
    await h.paint(tty("Unknown Claude resume target"));
    const send = session.sendGuidance("held through Claude resume");
    const settled = vi.fn();
    void send.then(settled, settled);
    vi.advanceTimersByTime(660_000);
    await vi.advanceTimersByTimeAsync(1);
    expect(settled).not.toHaveBeenCalled();
    expect(h.writes()).toEqual([]);
    await h.paint(claudeTty(claudeComposer));
    await vi.advanceTimersByTimeAsync(1_000);
    await send;
    expect(h.writes()).toEqual(["\x1b[200~held through Claude resume\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
