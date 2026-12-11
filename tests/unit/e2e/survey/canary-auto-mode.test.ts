/** Replay the native resume canary's Auto Mode decline, draft and snooze checks (C-E2E-57). */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { type ClaudeSessionApi, startClaude } from "../../../../src/index.ts";
import { installFakes, ptys, resetFakes, tempDir } from "../../../claude/helpers.ts";
import { withAutoModeResume } from "../../../e2e/canary/claude-auto-mode.ts";
import { finishClaudeResume } from "../../../e2e/survey/claude-scenarios.ts";
import { SignalRecording } from "../../../e2e/survey/recorder.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../../../fixtures/native-input-frame.ts";
import {
  idleScreen,
  offerOnScreen,
  offerScreen,
  workingText,
} from "../../../fixtures/offer-frames.ts";
import { nativeHooks } from "../../../fixtures/owned-turn/session.ts";

vi.mock("../../../e2e/survey/claude-scenarios.ts", () => ({ finishClaudeResume: vi.fn() }));

const staged = nativeFrameOutput(
  readNativeInputFrame(
    new URL("../../../fixtures/claude-2.1.332/offer-closed-staged.json", import.meta.url),
  ),
);
const offerStage = "decision smoke: Claude Auto Mode offer or dismissal missing";
const draftStage = "decision smoke: Claude staged draft turn not confirmed";
const snoozeStage = "decision smoke: Claude Auto Mode snooze lost";
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

test.each([
  ["matching evidence", "survey"],
  ["missing stamp", offerStage],
  ["expired stamp", offerStage],
  ["wrong submission", draftStage],
  ["duplicate submission", draftStage],
  ["offer after resume", snoozeStage],
  ["resume failed", "survey"],
] as const)("C-CLAUDE-27 C-ATTN-09 native Auto Mode resume checks %s", async (evidence, stage) => {
  installFakes();
  let live: ClaudeSessionApi | undefined;
  let resumed: ClaudeSessionApi | undefined;
  try {
    const home = tempDir();
    const config = join(home, ".claude.json");
    writeFileSync(config, "{}");
    const cwd = tempDir();
    live = await startClaude({
      cwd,
      permissionMode: "auto",
      initialSize: { cols: 140, rows: 40 },
    });
    // A resumed session has its own observers and fresh attention state.
    if (evidence === "offer after resume") {
      resumed = await startClaude({ cwd: tempDir(), initialSize: { cols: 140, rows: 40 } });
      await nativeHooks("claude", resumed, resumed.cwd, ptys[1]!).ready();
    }
    const pty = ptys[0]!;
    pty.emitData(idleScreen);
    await live.terminal.settled();
    const hooks = nativeHooks("claude", live, cwd, pty);
    await hooks.ready();
    vi.useFakeTimers();
    const mark = vi.fn();
    const probe = withAutoModeResume({ name: "resume", run: () => Promise.resolve() }, home, mark);
    const recording = new SignalRecording((text) => text, []);
    let current = live;
    const resume = vi.fn(() => {
      if (evidence === "resume failed") return Promise.reject(new Error("resume failed"));
      current = resumed ?? current;
      return Promise.resolve(current);
    });
    vi.mocked(finishClaudeResume).mockImplementationOnce(async (context) => {
      const active = await context.resume();
      if (evidence === "offer after resume") {
        ptys[1]!.emitData(offerOnScreen);
        await active.terminal.settled();
      }
    });
    const outcome = probe
      .run({
        get session() {
          return current;
        },
        project: { cwd, stateDir: home, sessionDir: (id) => join(home, id) },
        recording,
        canary: true,
        resume,
      })
      .then(
        () => "passed",
        (error: unknown) => error,
      );
    // Feed hooks only after their physical inputs have been sent on the fake PTY.
    await advance(500);
    expect(pty.writes.at(-1)).toBe("\r");
    await hooks.submit("first", "Count from 1 to 40, one number per line. No tools.");
    pty.emitData(offerScreen(workingText, "\u001b[38;3H\u001b[?25h"));
    await advance(500);
    const stagedPaste = pty.writes.at(-1);
    expect(stagedPaste?.startsWith("\x1b[200~First line.")).toBe(true);
    const draft = stagedPaste!.slice("\x1b[200~".length, -"\x1b[201~".length);
    pty.emitData(offerScreen(workingText, "\u001b[38;3H\u001b[?25h"));
    await advance(100);
    await hooks.stop("first");
    pty.emitData(offerOnScreen);
    await advance(1_000);
    expect(pty.writes.at(-1)).toBe("\x1b");
    if (evidence !== "missing stamp") {
      const stamp = evidence === "expired stamp" ? Date.now() - 8 * 86_400_000 : Date.now();
      writeFileSync(config, JSON.stringify({ autoModeEnvSetup: { dismissedAt: stamp } }));
    }
    pty.emitData(staged);
    await advance(2_500);
    if (stage !== offerStage) {
      expect(pty.writes.at(-1)).toBe("\r");
      await hooks.submit("second", evidence === "wrong submission" ? "unrelated" : draft);
      if (evidence === "duplicate submission") await hooks.submit("duplicate", draft);
      await hooks.stop("second");
      await advance(500);
    }
    if (stage === draftStage) await advance(90_000);
    expect(mark.mock.lastCall).toEqual([stage]);
    expect(resume).toHaveBeenCalledTimes(stage === snoozeStage || stage === "survey" ? 1 : 0);
    if (resume.mock.calls.length) {
      const marker = vi.mocked(finishClaudeResume).mock.lastCall?.[1];
      expect(marker).toEqual(expect.any(String));
      expect(draft).toContain(marker);
    }
    if (evidence === "resume failed")
      expect(await outcome).toMatchObject({ message: "resume failed" });
    else if (stage === "survey") expect(await outcome).toBe("passed");
    else if (stage === draftStage)
      expect(await outcome).toMatchObject({ message: "Timed out waiting for staged draft turn" });
    else expect(await outcome).toMatchObject({ reason: stage });
  } finally {
    vi.useRealTimers();
    try {
      try {
        await resumed?.teardown();
      } finally {
        await live?.teardown();
      }
    } finally {
      vi.resetAllMocks();
      resetFakes();
    }
  }
});
