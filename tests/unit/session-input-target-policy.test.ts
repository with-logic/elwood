/** Public session facades honor per-send overrides on unfamiliar screens (C-API-76). */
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

const adapters = [
  {
    agent: "Claude",
    Session: ClaudeSession,
    helper: claude,
    initialSize: { cols: 200, rows: 45 },
    composer: claudeTty(claudeComposer),
  },
  {
    agent: "Codex",
    Session: CodexSession,
    helper: codex,
    initialSize: { cols: 70, rows: 40 },
    composer: codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd()),
  },
] as const;

for (const { agent, Session, helper, initialSize, composer } of adapters) {
  test.each([
    {
      override: "default",
      sessionPolicy: "never",
      bounded: { inputTargetTimeout: "default" },
      retained: undefined,
    },
    {
      override: "never",
      sessionPolicy: "default",
      bounded: undefined,
      retained: { inputTargetTimeout: "never" },
    },
  ] as const)(`C-API-76 ${agent} facade honors a $override override at startup`, async (row) => {
    helper.installFakes();
    const facade = new Session({
      cwd: helper.tempDir(),
      initialSize,
      inputTargetTimeout: row.sessionPolicy,
      readinessBackstopMs: 20_000,
    });
    try {
      const session = await facade.start();
      const h = await observeBackstopSession(session, () => helper.ptys[0]!);
      await h.paint(tty("Unknown startup target"));
      const expired = facade.sendPrompt("bounded send", row.bounded);
      const retained = facade.sendMessage("retained send", row.retained);
      const expiredResult = vi.fn();
      const retainedResult = vi.fn();
      void expired.then(expiredResult, expiredResult);
      void retained.then(retainedResult, retainedResult);
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(660_000);
      await vi.advanceTimersByTimeAsync(1);
      expect(expiredResult).toHaveBeenCalledExactlyOnceWith(expect.any(SubmissionTimeoutError));
      expect(expiredResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ code: "wait_timeout", details: { dispatchStage: "none" } }),
      );
      expect(retainedResult).not.toHaveBeenCalled();
      expect(h.writes()).toEqual([]);
      await h.paint(composer);
      await vi.advanceTimersByTimeAsync(1_000);
      await retained;
      expect(h.writes()).toEqual(["\x1b[200~retained send\x1b[201~", "\r"]);
    } finally {
      vi.useRealTimers();
      await facade.teardown();
    }
  });

  test(`C-API-76 ${agent} keeps a live target hold when one send opts out of expiry`, async () => {
    helper.installFakes();
    const facade = new Session({ cwd: helper.tempDir(), initialSize, readinessBackstopMs: 20_000 });
    try {
      const session = await facade.start();
      const h = await observeBackstopSession(session, () => helper.ptys[0]!);
      await h.paint(composer);
      await vi.advanceTimersByTimeAsync(21_000);
      expect(session.status).toBe("ready");
      const overlay = session.terminal.writeOutput("\u001b[2J\u001b[HUnknown live target");
      await vi.advanceTimersByTimeAsync(1);
      await overlay;
      const send = facade.sendGuidance("retained on a live target", {
        inputTargetTimeout: "never",
      });
      const settled = vi.fn();
      void send.then(settled, settled);
      await vi.advanceTimersByTimeAsync(0);
      vi.advanceTimersByTime(660_000);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).not.toHaveBeenCalled();
      expect(h.writes()).toEqual([]);
      expect(h.warnings).toContainEqual(
        expect.objectContaining({ code: "screen_unrecognized", check: "input_target" }),
      );
      await h.paint(composer);
      await vi.advanceTimersByTimeAsync(1_000);
      await send;
      expect(h.writes()).toEqual(["\x1b[200~retained on a live target\x1b[201~", "\r"]);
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
