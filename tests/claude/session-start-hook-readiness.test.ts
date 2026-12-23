/** Claude's startup and resume hooks can release initial readiness (PRD §5.3, C-API-28). */
import { afterEach, expect, test, vi } from "vitest";
import {
  type ClaudeHookEventFor,
  type ClaudeSessionApi,
  resumeClaude,
  startClaude,
} from "../../src/index.ts";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: ClaudeSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

async function launch(source: "startup" | "resume") {
  installFakes();
  const cwd = tempDir();
  let session = await startClaude({ cwd });
  if (source === "resume") {
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      session_id: "claude-native",
      cwd,
      prompt: "previous conversation",
    } satisfies ClaudeHookEventFor<"UserPromptSubmit">);
    await session.stop();
    session = await resumeClaude({ cwd, elwoodSessionId: session.elwoodSessionId });
  }
  sessions.push(session);
  vi.useFakeTimers();
  const pty = ptys.at(-1)!;
  const hook = (source: string) =>
    pty.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "SessionStart",
      session_id: "claude-native",
      cwd,
      source,
    } satisfies ClaudeHookEventFor<"SessionStart">);
  return { session, hook, pty, paint: (frame: string) => paintSettled(pty, session, frame) };
}

test("C-API-28 Claude releases its configured composer on startup SessionStart without InstructionsLoaded", async () => {
  const { session, hook, pty, paint } = await launch("startup");
  await paint(claudeTty(claudeComposer));
  const sent = session.sendMessage("hello");
  void sent.catch(() => {});
  await hook("compact");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual([]);
  await hook("startup");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
  await sent;
  await hook("startup");
  expect(session.status).toBe("running");
});

test.each([
  "startup",
  "resume",
] as const)("C-API-28 C-ATTN-15 Claude's %s SessionStart readies a composer whose footer words are new", async (source) => {
  const { session, hook, paint } = await launch(source);
  const warnings: { code: string; check?: string }[] = [];
  session.on("warning", (warning) => warnings.push(warning));
  // Without the banner, only the footer proves the composer, and its words are new.
  const renamed = claudeComposer
    .replace(/-- INSERT -- .*$/m, "⏵⏵ turbo mode on (ctrl+t to toggle)")
    .split("\n")
    .slice(3)
    .join("\n");
  await paint(claudeTty(renamed));
  await hook(source);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(session.status).toBe("ready");
  expect(warnings).toEqual([
    expect.objectContaining({ code: "screen_unrecognized", check: "startup_composer" }),
  ]);
});

test("C-API-28 Claude holds a startup hook across its login chooser until the composer", async () => {
  const { session, hook, pty, paint } = await launch("startup");
  const sent = session.sendMessage("hello");
  void sent.catch(() => {});
  await hook("startup");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual([]);
  await paint(tty(capturedFrame("claude-2.1.339/startup/login-method-100")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual([]);
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
  await sent;
});

test.each([
  ["startup", 0],
  ["startup", 10_000],
  ["resume", 0],
  ["resume", 10_000],
] as const)("C-API-28 a Claude %s hook arriving %i ms after an unfamiliar prompt holds the send until its configured composer", async (source, elapsed) => {
  const { session, hook, pty, paint } = await launch(source);
  const queued = session.sendMessage("hello");
  const settled = vi.fn();
  void queued.then(settled, settled);
  await paint("Choose a workspace preference\r\nUse the previous choice?");
  await vi.advanceTimersByTimeAsync(elapsed);
  await hook(source);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).not.toHaveBeenCalled();
  expect(pty.writes).toEqual([]);
  await paint(claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
  await queued;
});
