/**
 * Conformance tests for the Codex try-resume-else-start entry point.
 * Covers PRD §5.6 and C-API-26.
 */

import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { startOrResumeCodex } from "../../src/index.ts";
import { safeSessionDir } from "../../src/state/files.ts";
import { createSessionRecord, prepareStateDir, writeSessionRecord } from "../../src/state/store.ts";
import { codexTty } from "../fixtures/trust-composer.ts";
import { observeBackstopSession } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);

describe("startOrResumeCodex", () => {
  test("C-API-26 resumes with a resume id and falls back without one", async () => {
    const cwd = tempDir();
    installFakes();
    const stateDir = join(cwd, ".elwood");
    prepareStateDir(stateDir, { cwd });
    const record = createSessionRecord({ cwd, id: "resumable", adapter: "codex" });
    writeSessionRecord(
      { ...record, codex: { resumeId: "codex-native" } },
      safeSessionDir(stateDir, "resumable"),
    );
    const resumed = await startOrResumeCodex({
      cwd,
      elwoodSessionId: "resumable",
      stateDir: join(cwd, ".elwood"),
      hooks: {},
      initialSize: { cols: 90, rows: 30 },
      autoupdate: false,
      autotrust: false,
      hookTimeoutMs: 5_000,
      reasoningEffort: "high",
      sandbox: "read-only",
      approvalPolicy: "never",
      strictVersionCheck: false,
    });
    expect(resumed.resumed).toBe(true);
    // C-API-29 privilege options survive the startOrResume resume path.
    expect(ptys.at(-1)!.options.args.join(" ")).toContain("--sandbox 'read-only'");
    expect(ptys.at(-1)!.options.args.join(" ")).toContain("--ask-for-approval 'never'");
    // C-CODEX-21 a resume must re-supply reasoningEffort: startOrResume forwards it.
    expect(ptys.at(-1)!.options.args.join(" ")).toContain('model_reasoning_effort="high"');
    expect(ptys.at(-1)!.options.args.join(" ")).toContain("timeout=10}"); // 5 s + 5 s slack
    expect(resumed.session.elwoodSessionId).toBe("resumable");
    const fresh = await startOrResumeCodex({ cwd, elwoodSessionId: "missing" });
    expect(fresh.resumed).toBe(false);
    await resumed.session.stop();
    await fresh.session.stop();
  });
});

test("C-API-26 highTrust expands and rejects conflicting posture on resume and fallback", async () => {
  const cwd = tempDir();
  installFakes();
  const stateDir = join(cwd, ".elwood");
  prepareStateDir(stateDir, { cwd, isImplicitDefaultStateDir: true });
  const record = createSessionRecord({ cwd, id: "high", adapter: "codex" });
  writeSessionRecord(
    { ...record, codex: { resumeId: "native", launch: { sandbox: "read-only" } } },
    safeSessionDir(stateDir, "high"),
  );
  for (const elwoodSessionId of ["high", "absent"]) {
    const result = await startOrResumeCodex({ cwd, elwoodSessionId, highTrust: true });
    expect(result.resumed).toBe(elwoodSessionId === "high");
    expect(ptys.at(-1)!.options.args.join(" ")).toContain("--sandbox 'danger-full-access'");
    await result.session.stop();
    await expect(
      startOrResumeCodex({ cwd, elwoodSessionId, highTrust: true, sandbox: "read-only" }),
    ).rejects.toMatchObject({ code: "codex_high_trust_conflict" });
  }
});

test("C-API-76 a resumed session honors both its input hold policy and a send override", async () => {
  const cwd = tempDir();
  installFakes();
  const stateDir = join(cwd, ".elwood");
  prepareStateDir(stateDir, { cwd });
  const record = createSessionRecord({ cwd, id: "resumable", adapter: "codex" });
  writeSessionRecord(
    { ...record, codex: { resumeId: "codex-native" } },
    safeSessionDir(stateDir, "resumable"),
  );
  const { session, resumed } = await startOrResumeCodex({
    cwd,
    elwoodSessionId: "resumable",
    initialSize: { cols: 70, rows: 40 },
    readinessBackstopMs: 20_000,
    inputTargetTimeout: "never",
  });
  try {
    expect(resumed).toBe(true);
    const h = await observeBackstopSession(session, () => ptys.at(-1)!);
    const expired = expect(
      session.sendPrompt("discarded by the override", { inputTargetTimeout: "default" }),
    ).rejects.toMatchObject({ code: "wait_timeout", details: { dispatchStage: "none" } });
    const sent = session.sendPrompt("held through resume");
    const settled = vi.fn();
    void sent.then(settled, settled);
    await h.paint("Unknown resume screen");
    vi.advanceTimersByTime(660_000);
    await vi.advanceTimersByTimeAsync(1);
    await expired;
    expect(settled).not.toHaveBeenCalled();
    expect(h.writes()).toEqual([]);
    // The backstop and the uninterrupted two-minute hold each report the startup target.
    expect(
      h.warnings.filter(
        (warning) => warning.code === "screen_unrecognized" && warning.check === "startup_composer",
      ),
    ).toHaveLength(2);
    await h.paint(codexTty(capturedFrame("codex-0.174.0/composer/idle-70").trimEnd()));
    await vi.advanceTimersByTimeAsync(1_000);
    await sent;
    expect(h.writes()).toEqual(["\x1b[200~held through resume\x1b[201~", "\r"]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
