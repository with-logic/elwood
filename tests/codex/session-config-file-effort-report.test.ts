/**
 * A fresh Codex start reads its config files' effort only once the launch shell has reported
 * its `CODEX_HOME`, which it does just before it starts Codex, so a startup file's output
 * cannot settle it early, and a report that cannot be resolved sets nothing. Both effort
 * warnings name what set the effort (PRD §5.3, §5.7, C-API-28).
 */
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { deadlineClock } from "../../src/core/timers.ts";
import { type StartCodexOptions, startCodex } from "../../src/index.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { codexHomeReportPath, restoreCodexHome } from "../helpers/codex-home.ts";
import { codexHomeWith, effort } from "./effort-config-files.ts";
import {
  deadlineOnDefaultFooter,
  effortDefault,
  effortLow,
  initialSize,
  paint,
  paste,
  sentinel,
} from "./effort-footer.ts";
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

test("C-API-28 a shell's frame before the CODEX_HOME report does not settle the effort", async () => {
  codexHomeWith({ "config.toml": effort("low") });
  const held: { path: string; text: string }[] = [];
  // The launch shell is still running its startup files: no report yet.
  const { session, queued, waited, pty } = await startWithReport((path, text) => {
    held.push({ path, text });
    rmSync(path);
  });
  try {
    pty.emitData("Now using node v22.11.0 (npm v10.9.0)\r\n");
    await vi.advanceTimersByTimeAsync(100);
    for (const { path, text } of held) writeFileSync(path, text);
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

const unconfirmed = (source: string) =>
  `Codex did not show the reasoning effort that ${source} requests within 50 seconds of launch; readiness was released on its status footer, and a mode or model picked before Codex applies its configuration can be discarded.`;
const unrecognized = (source: string) =>
  `Elwood did not recognize the reasoning effort that ${source} sets. Codex receives it unchanged, but readiness does not wait for Codex to apply it, so a mode or model picked before then can be discarded.`;
const configSource = "the model_reasoning_effort key of config.toml";
const profileSource = "the model_reasoning_effort key of the --profile config file";

type WarningRoute = {
  readonly route: string;
  readonly files: Readonly<Record<string, string>>;
  readonly options: Partial<StartCodexOptions>;
  readonly message: string;
};

test.each<WarningRoute>([
  {
    route: "configOverrides",
    files: {},
    options: { configOverrides: ['model_reasoning_effort="low"'] },
    message: unconfirmed("the last model_reasoning_effort entry in configOverrides"),
  },
  {
    route: "config.toml",
    files: { "config.toml": effort("low") },
    options: {},
    message: unconfirmed(configSource),
  },
  {
    route: "the --profile file",
    files: { "deep.config.toml": effort("low") },
    options: { profile: "deep" },
    message: unconfirmed(profileSource),
  },
])("C-API-28 an unconfirmed effort names $route", async ({ files, options, message }) => {
  codexHomeWith(files);
  const { session, warnings, waited } = await deadlineOnDefaultFooter(options, {
    afterFrameMs: 50_500,
  });
  try {
    expect(await waited).toBe("ready");
    expect(warnings.map((warning) => warning.message)).toEqual([message]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each<WarningRoute>([
  {
    route: "config.toml",
    files: { "config.toml": effort("extreme") },
    options: {},
    message: unrecognized(configSource),
  },
  {
    route: "the --profile file over config.toml",
    files: { "config.toml": effort("low"), "deep.config.toml": effort("extreme") },
    options: { profile: "deep" },
    message: unrecognized(profileSource),
  },
])("C-API-28 an unrecognized effort set by $route holds no wait and warns once, naming it", async ({
  files,
  options,
  message,
}) => {
  codexHomeWith(files);
  const { session, warnings, queued, waited, pty } = await deadlineOnDefaultFooter(options);
  try {
    expect(await waited).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
    expect(warnings.map((warning) => warning.message)).toEqual([message]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});
