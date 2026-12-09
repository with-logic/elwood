/**
 * `readinessBackstopMs` moves the Claude and Codex initial-readiness backstop on a start and a
 * resume, is never written to the session record, so a resume without it uses 60 seconds, and
 * an out-of-range value is rejected before preflight, state or spawn (PRD §5.1, §5.2, §5.3,
 * §5.5, §5.6, C-API-75).
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { resetCodexPreflightCacheForTests } from "../../src/codex/preflight.ts";
import {
  ClaudeSession,
  CodexSession,
  type ElwoodAgentSession,
  type ElwoodWarningEvent,
  startClaude,
  startCodex,
  startOrResumeClaude,
  startOrResumeCodex,
} from "../../src/index.ts";
import { setCommandRunnerForTests } from "../../src/runtime/seams.ts";
import { resetPreflightCacheForTests } from "../../src/runtime/update/once.ts";
import * as claude from "../claude/helpers.ts";
import * as codex from "../codex/helpers.ts";
import { codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { resumableStateDir, sessionState } from "../helpers/session-state.ts";

type Options = { readonly readinessBackstopMs?: number };
type Launch = { readonly cwd: string; readonly stateDir?: string } & Options;

const sessions: ElwoodAgentSession[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  claude.resetFakes();
  codex.resetFakes();
});

const adapters = [
  {
    agent: "claude",
    name: "Claude",
    harness: claude,
    start: (launch: Launch): Promise<ElwoodAgentSession> => startClaude(launch),
    facade: (launch: Launch): Promise<ElwoodAgentSession> => new ClaudeSession(launch).start(),
    resume: async (launch: Launch & { readonly elwoodSessionId: string }) =>
      startOrResumeClaude(launch),
    // Claude 2.1.332's text-style picker on a first launch: no configured composer.
    frame: tty(capturedFrame("claude-2.1.332/startup/theme-picker").trimEnd()),
  },
  {
    agent: "codex",
    name: "Codex",
    harness: codex,
    start: (launch: Launch): Promise<ElwoodAgentSession> => startCodex(launch),
    facade: (launch: Launch): Promise<ElwoodAgentSession> => new CodexSession(launch).start(),
    resume: async (launch: Launch & { readonly elwoodSessionId: string }) =>
      startOrResumeCodex(launch),
    // Codex 0.164's boot composer, without the footer that shows a configured session.
    frame: codexTty(capturedFrame("codex-0.164.0/boot/boot-composer").trimEnd()),
  },
] as const;

/** Values a dynamically typed caller can pass, the declared type refuses some. */
const invalid = [
  9_999,
  3_600_001,
  10_000.5,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  "15000" as unknown as number,
  Object.create(null) as number,
];

/** Counts preflight's probes from here on, with its caches cold. */
function countProbes() {
  const probes = { count: 0 };
  resetPreflightCacheForTests();
  resetCodexPreflightCacheForTests();
  setCommandRunnerForTests(() => {
    probes.count += 1;
    return { status: 1, stdout: "", stderr: "" };
  });
  return probes;
}

for (const { agent, name, harness, start, facade, resume, frame } of adapters) {
  const message = (seconds: number) =>
    `No configured ${name} composer was recognized within ${seconds} seconds of the first frame. From now on, held input goes to the first screen without a hold once visible text has followed the launch's handoff marker; a launch without the marker keeps this release off, though a configured composer or readiness hook still makes the session ready. It never goes to a startup-denylist screen. Raw input (sendKeys, terminal.sendInput or xterm.input) or an answerDialog call before the release moves it to one full backstop after the last of them.`;

  /** Paint the adapter's startup frame and return its backstop warnings so far. */
  const observeBackstop = async (session: ElwoodAgentSession) => {
    sessions.push(session);
    const warnings: ElwoodWarningEvent[] = [];
    session.on("warning", (warning) => warnings.push(warning));
    // The startup warning gate opens on a real timer before this test takes over the clock.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    vi.useFakeTimers();
    harness.ptys.at(-1)!.emitData(frame);
    const settled = session.terminal.settled();
    await vi.advanceTimersByTimeAsync(0);
    await settled;
    return () =>
      warnings
        .filter(({ code }) => code === "initial_ready_backstop")
        .map((event) => event.message);
  };

  test.each([
    15_000, 10_000,
  ])(`C-API-75 ${name}'s backstop falls %d ms after the first frame, unrecorded`, async (readinessBackstopMs) => {
    harness.installFakes();
    const stateDir = harness.tempDir();
    const session = await start({ cwd: harness.tempDir(), stateDir, readinessBackstopMs });
    const backstops = await observeBackstop(session);
    await vi.advanceTimersByTimeAsync(readinessBackstopMs - 100);
    expect(backstops()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(backstops()).toEqual([message(readinessBackstopMs / 1_000)]);
    expect(sessionState(stateDir, session.elwoodSessionId).record).not.toMatch(/backstop/i);
  });

  test(`C-API-75 the lazy ${name}Session passes readinessBackstopMs to its start`, async () => {
    harness.installFakes();
    const session = await facade({ cwd: harness.tempDir(), readinessBackstopMs: 15_000 });
    const backstops = await observeBackstop(session);
    await vi.advanceTimersByTimeAsync(14_900);
    expect(backstops()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(backstops()).toEqual([message(15)]);
  });

  test.each([
    { options: { readinessBackstopMs: 20_000 }, seconds: 20 },
    { options: {}, seconds: 60 },
  ])(`C-API-75 a ${name} resume with $options warns at $seconds s`, async ({
    options,
    seconds,
  }) => {
    const cwd = harness.tempDir();
    harness.installFakes();
    const stateDir = resumableStateDir(agent, cwd, "resumable");
    const { session, resumed } = await resume({
      cwd,
      elwoodSessionId: "resumable",
      stateDir,
      ...options,
    });
    expect(resumed).toBe(true);
    const backstops = await observeBackstop(session);
    await vi.advanceTimersByTimeAsync(seconds * 1_000 - 100);
    expect(backstops()).toEqual([]);
    await vi.advanceTimersByTimeAsync(200);
    expect(backstops()).toEqual([message(seconds)]);
  });

  test.each(
    invalid,
  )(`C-API-75 ${name} rejects readinessBackstopMs %s before preflight`, async (readinessBackstopMs) => {
    const cwd = harness.tempDir();
    harness.installFakes();
    const stateDir = resumableStateDir(agent, cwd, "resumable");
    const probes = countProbes();
    const rejection = {
      code: `${agent}_invalid_readiness_backstop`,
      details: { readinessBackstopMs },
    };
    await expect(start({ cwd, readinessBackstopMs })).rejects.toMatchObject(rejection);
    // A rejected fresh start makes no state directory under `cwd`.
    expect(existsSync(join(cwd, ".elwood"))).toBe(false);
    await expect(
      resume({ cwd, elwoodSessionId: "resumable", stateDir, readinessBackstopMs }),
    ).rejects.toMatchObject(rejection);
    expect({ probes: probes.count, ptys: harness.ptys.length }).toEqual({ probes: 0, ptys: 0 });
  });

  test(`C-API-75 ${name} accepts the one-hour maximum`, async () => {
    harness.installFakes();
    const session = await start({ cwd: harness.tempDir(), readinessBackstopMs: 3_600_000 });
    sessions.push(session);
    expect(session.status).toBe("running");
  });
}
