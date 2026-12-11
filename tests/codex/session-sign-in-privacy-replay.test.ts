/** Replay Codex 0.175.0 navigating to the signed-out API key field (PRD §4.2, §5.4). */
import { afterEach, expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import { setSignInScreensHiddenForTests } from "../../src/runtime/readiness/sign-in-screen-seam.ts";
import { tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { queueLaunchCredentialRecords } from "../helpers/launch-handoff.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const key = "azk-elwood-fake-0123456789abcdef0123";
const fragmentLength = 8;
const backstopMs = 15_000;

afterEach(() => {
  vi.unstubAllEnvs();
  setSignInScreensHiddenForTests(false);
});

type ReplayCase =
  | { id: "C-E2E-49"; source: "host"; cols: 189 }
  | { id: "C-E2E-53"; source: "profile"; cols: 189 | 40 };

const cases = [
  { id: "C-E2E-49", source: "host", cols: 189 },
  { id: "C-E2E-53", source: "profile", cols: 189 },
  { id: "C-E2E-53", source: "profile", cols: 40 },
] satisfies ReplayCase[];

test.each(cases)("$id Codex startup reports protect a $source key at $cols columns", async ({
  source,
  cols,
}) => {
  vi.stubEnv("OPENAI_API_KEY", source === "host" ? key : undefined);
  setSignInScreensHiddenForTests(source === "profile");
  const { session, activities, warnings, paint, writes } = await start(
    {
      readinessBackstopMs: backstopMs,
      ...(cols === 40 && { initialSize: { cols, rows: 40 } }),
    },
    { version: "0.175.0" },
  );
  const pty = ptys[0]!;
  expect(pty.size.cols).toBe(cols);
  expect(pty.options.env["OPENAI_API_KEY"] === key).toBe(source === "host");
  queueLaunchCredentialRecords(pty, [key]);

  const screen = () => session.terminal.snapshot().text;
  const page = (name: string) => capturedFrame(`codex-0.175.0/startup/${name}-${cols}`).trimEnd();
  const reports = () => activities.filter((event) => event.kind === "unrecognized_startup");
  const backstops = () => warnings.filter(({ code }) => code === "initial_ready_backstop");
  const firstOutputAt = Date.now();
  const advanceToMsAfterFirstOutput = (elapsedMs: number) =>
    vi.advanceTimersByTimeAsync(firstOutputAt + elapsedMs - Date.now());

  await paint(tty(page("sign-in")));
  expect(screen().includes("Sign in with ChatGPT")).toBe(true);
  await session.sendKeys("3");
  // Each recorded navigation step reached its next screen about 250 ms later.
  await advanceToMsAfterFirstOutput(250);
  await paint(tty(page("sign-in-other")));
  expect(screen().includes("Use an OpenAI API key")).toBe(true);
  await session.sendKeys("\r");
  await advanceToMsAfterFirstOutput(500);
  await paint(tty(page("api-key-page")));
  expect(screen().includes(key)).toBe(true);

  await advanceToMsAfterFirstOutput(9_999);
  expect(reports().length).toBe(0);
  await advanceToMsAfterFirstOutput(10_000);
  expect(reports().map(({ label }) => label)).toEqual(["initial_ready_deadline"]);
  await advanceToMsAfterFirstOutput(backstopMs - 1);
  expect(backstops().length).toBe(0);
  expect(reports().length).toBe(1);
  await advanceToMsAfterFirstOutput(backstopMs);
  expect(backstops().map(({ message }) => message)).toEqual([
    expect.stringContaining("within 15 seconds of the first frame"),
  ]);
  expect(reports().map(({ label }) => label)).toEqual([
    "initial_ready_deadline",
    "initial_ready_backstop",
  ]);
  expect(screen().includes(key)).toBe(true);
  expect(writes()).toEqual(["3", "\r"]);

  const all = JSON.stringify(activities);
  switch (source) {
    case "host":
      expect(reports().every(({ text }) => text === redactedSignInScreenText)).toBe(true);
      expect(all.includes(key)).toBe(false);
      break;
    case "profile": {
      expect(reports().every(({ text }) => text.includes("[REDACTED]"))).toBe(true);
      const fragments = Array.from({ length: key.length - fragmentLength + 1 }, (_, i) =>
        key.slice(i, i + fragmentLength),
      );
      expect(fragments.some((fragment) => all.includes(fragment))).toBe(false);
      break;
    }
  }
});
