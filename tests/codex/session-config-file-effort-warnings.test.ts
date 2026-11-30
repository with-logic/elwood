/** Effort warnings name the deciding Codex config source (PRD §5.3, §5.7, C-API-28). */
import { afterEach, expect, test, vi } from "vitest";
import type { StartCodexOptions } from "../../src/index.ts";
import { restoreCodexHome } from "../helpers/codex-home.ts";
import { codexHomeWith, effort } from "./effort-config-files.ts";
import { deadlineOnDefaultFooter, paste } from "./effort-footer.ts";
import { resetFakes } from "./helpers.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetFakes();
  restoreCodexHome();
});

const unconfirmed = (source: string) =>
  `Codex did not show the reasoning effort that ${source} requests within 50 seconds of launch; readiness was released on its status footer, and a mode or model picked before Codex applies its configuration can be discarded.`;
const unrecognized = (source: string) =>
  `Elwood did not recognize the reasoning effort that ${source} sets. Codex receives it unchanged, but readiness does not wait for Codex to apply it, so a mode or model picked before then can be discarded.`;
const configSource = "the model_reasoning_effort key of config.toml";
const profileSource = "the model_reasoning_effort key of the --profile config file";
const overrideSource = "the last model_reasoning_effort entry in configOverrides";

test.each([
  ["none", []],
  ["extreme", [unrecognized(overrideSource)]],
] as const)("C-API-28 override %s prevents an effort from a selected profile", async (value, expected) => {
  codexHomeWith({ "deep.config.toml": effort("low") });
  const { session, warnings, queued, waited, pty } = await deadlineOnDefaultFooter({
    profile: "deep",
    configOverrides: [`model_reasoning_effort="${value}"`],
  });
  try {
    expect(pty.writes).toContain(paste);
    expect(await waited).toBe("ready");
    await queued;
    expect(warnings.map((warning) => warning.message)).toEqual(expected);
  } finally {
    vi.useRealTimers();
    await session.teardown();
  }
});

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
