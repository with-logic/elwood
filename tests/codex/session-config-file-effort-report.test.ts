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
import { type ElwoodWarningEvent, startCodex } from "../../src/index.ts";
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
  const warnings: ElwoodWarningEvent[] = [];
  session.on("warning", (warning) => warnings.push(warning));
  const queued = session.sendMessage("after configuration");
  void queued.catch(() => undefined);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const waited = session.waitForStatus((status) => status === "ready");
  void waited.catch(() => undefined);
  return { session, queued, waited, warnings, pty: ptys[0]! };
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
  const { session, queued, waited, warnings, pty, publishReport } = await startBeforeHomeReport();
  try {
    pty.emitData(shellBanner);
    await vi.advanceTimersByTimeAsync(100);
    expect(warnings).toEqual([]);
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

async function withLateHomeReport(
  reportMs: number,
  check: (started: Awaited<ReturnType<typeof startBeforeHomeReport>>) => Promise<void>,
) {
  codexHomeWith({ "config.toml": effort("low") });
  const started = await startBeforeHomeReport();
  const { session, pty, publishReport } = started;
  try {
    pty.emitData(shellBanner);
    await vi.advanceTimersByTimeAsync(reportMs);
    publishReport();
    pty.emitData(bootFrame);
    await vi.advanceTimersByTimeAsync(500);
    await check(started);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
}

test("C-API-28 a home report at 49 seconds waits until the original deadline", async () => {
  await withLateHomeReport(49_000, async ({ session, pty, warnings, queued, waited }) => {
    expect(session.status).not.toBe("ready");
    expect(pty.writes).not.toContain(paste);
    expect(warnings).toEqual([
      expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
    ]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(pty.writes).toContain(paste);
    expect(await waited).toBe("ready");
    await queued;
  });
});

test("C-API-28 a home report at 55 seconds releases readiness with one config-sourced warning", async () => {
  await withLateHomeReport(55_000, async ({ pty, warnings, queued, waited }) => {
    expect(pty.writes).toContain(paste);
    expect(await waited).toBe("ready");
    await queued;
    expect(warnings).toEqual([
      expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
      expect.objectContaining({
        code: "codex_effort_unconfirmed",
        message: expect.stringContaining("the model_reasoning_effort key of config.toml"),
        raw: "codex_effort_unconfirmed",
      }),
    ]);
  });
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

test.each([
  [
    "an unresolved home",
    (text: string, home: string) => text.replace(home, join(home, "missing")),
    "ENOENT",
  ],
  ["a malformed report", (text: string) => `${text}\0`, "UnknownError"],
] as const)("C-API-28 %s warns once and holds no configured effort", async (_name, corrupt, errorCode) => {
  const home = codexHomeWith({ "config.toml": effort("low") });
  const { session, queued, waited, warnings, pty } = await startWithReport((path, text) => {
    writeFileSync(path, corrupt(text, home));
  });
  try {
    pty.emitData(bootFrame);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(await waited).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
    expect(warnings).toEqual([
      {
        agent: "codex",
        elwoodSessionId: session.elwoodSessionId,
        source: "lifecycle",
        code: "codex_effort_config_unreadable",
        configSource: "home_report",
        errorCode,
        severity: "warning",
        message:
          "Elwood could not read the launch shell's CODEX_HOME report to determine the Codex reasoning effort.",
        raw: "codex_effort_config_unreadable",
      },
    ]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
