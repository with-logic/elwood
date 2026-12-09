/**
 * A readiness hook that fires while a screen on Codex's startup denylist is up marks nothing and
 * writes nothing, before or after the readiness deadline, and only Codex's configured composer
 * after it releases the queued input, once; the backstop still reports the screen it falls on;
 * a resumed transcript or footer title that quotes an entry above that composer holds nothing
 * (PRD §5.3, §5.4, C-ATTN-14). Codex fires `SessionStart` only with the first prompt, so the
 * hook here stands for a version that would fire it earlier.
 */
import { afterEach, expect, test, vi } from "vitest";
import { redactedSignInScreenText } from "../../src/core/activity/startup.ts";
import type {
  CodexSessionApi,
  ElwoodActivityEvent,
  ElwoodWarningEvent,
  StartCodexOptions,
} from "../../src/index.ts";
import { resumeCodex, startCodex } from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

const paint = (session: CodexSessionApi, bytes: string, pty = 0) =>
  paintSettled(ptys[pty]!, session, bytes);
const listedScreen = (capture: string) => tty(capturedFrame(capture).trimEnd());
const bootComposer = () => codexTty(capturedFrame("codex-0.174.0/update/start-boot-composer"));

async function started(options: Omit<StartCodexOptions, "cwd"> = {}) {
  installFakes();
  const session = await startCodex({ cwd: tempDir(), ...options });
  sessions.push(session);
  const warnings: ElwoodWarningEvent[] = [];
  const activities: ElwoodActivityEvent[] = [];
  session.on("warning", (event) => warnings.push(event));
  session.on("activity", (event) => activities.push(event));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  return { session, sent: session.sendMessage("hello"), warnings, activities };
}

async function startHeld(capture: string, options: Omit<StartCodexOptions, "cwd"> = {}) {
  const start = await started(options);
  await paint(start.session, listedScreen(capture));
  await becomeReady(start.session.elwoodSessionId, start.session.cwd);
  return start;
}

test.each([
  ["sign-in screen", "codex-0.171.0/startup/sign-in"],
  ["sign-in submenu at 40 columns", "codex-0.174.0/startup/sign-in-other-40"],
  ["API key page", "codex-0.174.0/startup/api-key-page-100"],
])("C-ATTN-14 SessionStart under Codex's %s writes nothing until its composer", async (_, capture) => {
  const { session, sent } = await startHeld(capture);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

test("C-ATTN-14 C-API-76 Codex's boot composer after a denylisted screen holds until the backstop, which reports it and releases onto it", async () => {
  const { session, sent, warnings, activities } = await startHeld(
    "codex-0.174.0/startup/sign-in-other-100",
    { initialSize: { cols: 100, rows: 30 } },
  );
  await paint(session, bootComposer());
  await vi.advanceTimersByTimeAsync(59_900);
  expect(ptys[0]!.writes).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(warnings.map(({ code }) => code)).toEqual(["initial_ready_backstop"]);
  // The boot composer is Codex's own screen, so only the backstop reports it, and the listed
  // screen before it is no recognized hold (C-API-75). This start showed a sign-in page, so
  // the report carries no screen (C-ATTN-06).
  const unrecognized = activities.filter(({ kind }) => kind === "unrecognized_startup");
  expect(unrecognized).toEqual([
    expect.objectContaining({
      label: "initial_ready_backstop",
      text: redactedSignInScreenText,
    }),
  ]);
  // The listed screen is gone and Codex's late gate has passed, so the release falls here.
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~"]);
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

test("C-ATTN-14 a denylisted screen first drawn after the deadline holds until Codex's configured composer", async () => {
  const { session, sent } = await started({
    initialSize: { cols: 100, rows: 40 },
    reasoningEffort: "high",
  });
  await paint(session, bootComposer());
  await vi.advanceTimersByTimeAsync(11_000);
  // After the deadline Elwood's own unrecognized-startup block also covers this screen.
  await paint(session, listedScreen("codex-0.174.0/startup/sign-in-other-100"));
  await becomeReady(session.elwoodSessionId, session.cwd);
  await paint(session, tty("  >_ OpenAI Codex (v0.174.0)\n\n\n• Working (0s • esc to interrupt)"));
  await vi.advanceTimersByTimeAsync(1_000);
  // Its footer still shows Codex's default effort, not the requested `high`.
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(2_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, codexTty(codexComposer.replace("default", "high")));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

/** Real Codex 0.174.0 after a turn, at 70 columns, its prompt, reply and title quoting entries. */
const quotingTurn = capturedFrame("codex-0.174.0/composer/after-turn-70")
  .trimEnd()
  .replace("› Reply with just: ok", "› Should I pick Trust and continue?")
  .replace("• ok", "• Done.\n\n  The banner now reads Update now.")
  .replace("project · Reply\n  with ok", "project · Add\n  Update now");

test("C-ATTN-14 a resumed Codex transcript quoting denylist entries above its composer holds nothing", async () => {
  installFakes();
  const cwd = tempDir();
  const original = await startCodex({ cwd });
  await becomeReady(original.elwoodSessionId, cwd);
  await original.stop();
  const initialSize = { cols: 70, rows: 30 };
  const session = await resumeCodex({
    cwd,
    elwoodSessionId: original.elwoodSessionId,
    initialSize,
  });
  sessions.push(session);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  const sent = session.sendMessage("hello");
  await paint(session, codexTty(quotingTurn), 1);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[1]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});
