/** Claude's startup and resume hooks can release initial readiness (PRD §5.3, C-API-28). */
import { afterEach, expect, test, vi } from "vitest";
import { type ClaudeSessionApi, resumeClaude, startClaude } from "../../src/index.ts";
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
    });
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
    });
  return { session, hook, pty, paint: (frame: string) => paintSettled(pty, session, frame) };
}

test.each([
  "startup",
  "resume",
] as const)("C-API-28 Claude releases a queued message once on its %s hook without InstructionsLoaded", async (source) => {
  const { session, hook, pty, paint } = await launch(source);
  // A new footer wording. Neither the configured-composer fallback nor DECSET is available.
  await paint("Claude is listening");
  const sent = session.sendMessage("hello");
  void sent.catch(() => {});
  await hook("compact");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual([]);
  await hook(source);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
  await sent;
  await hook(source);
  expect(session.status).toBe("running");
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

test("C-API-28 Claude withholds a pending Enter on a login chooser after input-loop readiness", async () => {
  const { session, hook, pty, paint } = await launch("startup");
  const sent = session.sendMessage("hello");
  void sent.catch(() => {});
  await paint("Claude is listening");
  await hook("startup");
  await vi.advanceTimersByTimeAsync(500);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~"]);
  await paint(tty(capturedFrame("claude-2.1.339/startup/login-method-100")));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~"]);
  expect(session.status).toBe("blocked");
  await paint("Claude is listening");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(pty.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
  await sent;
  expect(session.statusDecisions().some(({ reason }) => reason.includes("backstop"))).toBe(false);
});
