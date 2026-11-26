/**
 * Without `reasoningEffort` or a `configOverrides` effort, a fresh Codex start waits for the
 * effort its config files set, in the `CODEX_HOME` its launch shell reported: the `--profile`
 * file's root key, else config.toml's, read at the first frame once that report exists. A
 * resume reads no file (PRD §5.3, C-API-28).
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { StartCodexOptions } from "../../src/index.ts";
import { restoreCodexHome } from "../helpers/codex-home.ts";
import { codexHomeWith, effort } from "./effort-config-files.ts";
import {
  deadlineOnDefaultFooter,
  effortDefault,
  effortLow,
  paint,
  paste,
  resumeWithQueuedMessage,
} from "./effort-footer.ts";
import { resetFakes } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
  restoreCodexHome();
});

test.each<{
  readonly route: string;
  readonly files: Readonly<Record<string, string>>;
  readonly options: Partial<StartCodexOptions>;
}>([
  { route: "config.toml", files: { "config.toml": effort("low") }, options: {} },
  {
    route: "the --profile file over config.toml",
    files: { "config.toml": effort("none"), "deep.config.toml": effort("low") },
    options: { profile: "deep" },
  },
  {
    route: "config.toml under a --profile file that sets no effort",
    files: { "config.toml": effort("low"), "deep.config.toml": "model = 'gpt-6-luna'\n" },
    options: { profile: "deep" },
  },
])("C-API-28 a fresh start waits for the effort set by $route", async ({ files, options }) => {
  codexHomeWith(files);
  const { session, warnings, queued, waited, pty } = await deadlineOnDefaultFooter(options);
  try {
    expect(session.status).not.toBe("ready");
    expect(pty.writes).not.toContain(paste);
    pty.emitData(paint(effortLow));
    await vi.advanceTimersByTimeAsync(500);
    expect(await waited).toBe("ready");
    await queued;
    expect(warnings).toEqual([]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test.each<{ readonly route: string; readonly files: Readonly<Record<string, string>> }>([
  { route: "nothing", files: {} },
  { route: "config.toml setting none", files: { "config.toml": effort("none") } },
  {
    route: "a --profile file setting none over config.toml",
    files: { "config.toml": effort("low"), "deep.config.toml": effort("none") },
  },
])("C-API-28 a fresh start whose config files request $route holds no wait", async ({ files }) => {
  codexHomeWith(files);
  const { session, warnings, queued, waited, pty } = await deadlineOnDefaultFooter({
    profile: "deep",
  });
  try {
    expect(await waited).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
    expect(warnings).toEqual([]);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-28 config.toml's effort is read at the first frame and kept", async () => {
  const home = codexHomeWith({ "config.toml": effort("low") });
  const { session, waited, pty } = await deadlineOnDefaultFooter({}, { afterFrameMs: 100 });
  try {
    // Another session's `setModel` can hold a picker's selection in the file for a while.
    writeFileSync(join(home, "config.toml"), effort("none"));
    await vi.advanceTimersByTimeAsync(10_500);
    expect(session.status).not.toBe("ready");
    expect(pty.writes).not.toContain(paste);
    pty.emitData(paint(effortLow));
    await vi.advanceTimersByTimeAsync(500);
    expect(await waited).toBe("ready");
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

test("C-API-28 a resume reads no config file: the thread keeps the effort it ran with", async () => {
  codexHomeWith({ "config.toml": effort("low") });
  const { resumed, queued, ready, render, pty } = await resumeWithQueuedMessage({});
  try {
    await render(effortDefault);
    expect(await ready).toBe("ready");
    await queued;
    expect(pty.writes).toContain(paste);
  } finally {
    await resumed.teardown();
  }
});
