/**
 * A fresh Codex start reads its config files' effort only once the launch shell has reported
 * its `CODEX_HOME`, which it does just before it starts Codex, so a startup file's output
 * cannot settle it early, or restart the readiness deadline, and a report that cannot be
 * resolved sets nothing (PRD §5.3, §5.7, C-API-28).
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { startCodex } from "../../src/index.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { codexHomeReportPath, restoreCodexHome } from "../helpers/codex-home.ts";
import { codexHomeWith, effort } from "./effort-config-files.ts";
import { effortDefault, effortLow, initialSize, paint, paste, sentinel } from "./effort-footer.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
  restoreCodexHome();
});

/**
 * Start with a queued message once `edit` has replaced each launch's `CODEX_HOME` report,
 * given its path and what the launch shell would have written. Callers tear the session down.
 */
async function startWithReport(edit: (path: string, text: string) => void) {
  installFakes();
  const fake = currentPtyFactory();
  setPtyFactoryForTests((options) => {
    const pty = fake(options);
    const path = codexHomeReportPath(options.args);
    if (path !== undefined) edit(path, readFileSync(path, "utf8"));
    return pty;
  });
  vi.spyOn(deadlineClock, "now").mockImplementation(() => Date.now());
  const session = await startCodex({ cwd: tempDir(), initialSize });
  const queued = session.sendMessage("after configuration");
  void queued.catch(() => undefined);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const waited = session.waitForStatus((status) => status === "ready");
  void waited.catch(() => undefined);
  return { session, queued, waited, pty: ptys[0]! };
}

const bootFrame = paint(effortDefault.replace("elwood-boot-CAPTURE", sentinel));
const shellBanner = "Now using node v22.11.0 (npm v10.9.0)\r\n";

async function startBeforeHomeReport() {
  const held: { path: string; text: string }[] = [];
  const started = await startWithReport((path, text) => {
    held.push({ path, text });
    rmSync(path);
  });
  return {
    ...started,
    publishReport: () => {
      for (const { path, text } of held) writeFileSync(path, text);
    },
  };
}

test("C-API-28 a shell's frame before the CODEX_HOME report does not settle the effort", async () => {
  codexHomeWith({ "config.toml": effort("low") });
  const { session, queued, waited, pty, publishReport } = await startBeforeHomeReport();
  try {
    pty.emitData(shellBanner);
    await vi.advanceTimersByTimeAsync(100);
    publishReport();
    pty.emitData(bootFrame);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(session.status).not.toBe("ready");
    expect(pty.writes).not.toContain(paste);
    pty.emitData(paint(effortLow));
    await vi.advanceTimersByTimeAsync(500);
    expect(await waited).toBe("ready");
    await queued;
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each([
  49_000, 55_000,
])("C-API-28 a home report at %i ms keeps the original effort deadline", async (reportMs) => {
  codexHomeWith({ "config.toml": effort("low") });
  const { session, queued, waited, pty, publishReport } = await startBeforeHomeReport();
  let reachedReady = false;
  session.on("status", ({ status }) => {
    reachedReady ||= status === "ready";
  });
  try {
    pty.emitData(shellBanner);
    await vi.advanceTimersByTimeAsync(reportMs);
    publishReport();
    pty.emitData(bootFrame);
    await vi.advanceTimersByTimeAsync(500);
    if (reportMs < 50_000) {
      expect(reachedReady).toBe(false);
      expect(pty.writes).not.toContain(paste);
      await vi.advanceTimersByTimeAsync(1_500);
    }
    expect(reachedReady).toBe(true);
    expect(await waited).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-28 reads the reported home's config on the first frame and keeps that effort", async () => {
  const reportedHome = codexHomeWith({ "config.toml": effort("none") });
  const parentHome = codexHomeWith({ "config.toml": effort("none") });
  const { session, queued, waited, pty } = await startWithReport((path, text) => {
    writeFileSync(path, text.replace(parentHome, reportedHome));
  });
  try {
    const config = join(reportedHome, "config.toml");
    writeFileSync(config, effort("low"));
    pty.emitData(bootFrame);
    await vi.advanceTimersByTimeAsync(100);
    writeFileSync(config, effort("none"));
    await vi.advanceTimersByTimeAsync(10_500);
    expect(session.status).not.toBe("ready");
    expect(pty.writes).not.toContain(paste);
    pty.emitData(paint(effortLow));
    await vi.advanceTimersByTimeAsync(500);
    expect(await waited).toBe("ready");
    await queued;
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-28 a report naming a CODEX_HOME that cannot be resolved sets nothing: no stall", async () => {
  const home = codexHomeWith({ "config.toml": effort("low") });
  const { session, queued, waited, pty } = await startWithReport((path, text) => {
    writeFileSync(path, text.replace(home, join(home, "missing")));
  });
  try {
    pty.emitData(bootFrame);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(await waited).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
