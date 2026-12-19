/** Public Claude interrupts retry a swallowed Escape (PRD §5.3, C-API-38). */
import { afterEach, expect, test, vi } from "vitest";
import { startClaude } from "../../src/index.ts";
import { installFakes, ptys, showComposer, tempDir } from "./helpers.ts";
import { disposeQuestionSessions } from "./question-session-helpers.ts";
import { questionTurnSession } from "./question-turn-helpers.ts";

afterEach(async () => {
  vi.useRealTimers();
  await disposeQuestionSessions();
});

test("C-API-38 concurrent Claude interrupts share one delayed Escape retry", async () => {
  installFakes();
  const cwd = tempDir();
  const session = await startClaude({ cwd });
  showComposer();
  await session.terminal.settled();
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "InstructionsLoaded",
    session_id: "claude-1",
    cwd,
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  });
  await session.sendMessage("write a long essay");
  vi.useFakeTimers();
  const first = session.interrupt();
  const second = session.interrupt();
  await vi.advanceTimersByTimeAsync(249);
  expect(ptys[0]!.writes.filter((input) => input === "\u001b")).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(ptys[0]!.writes.filter((input) => input === "\u001b")).toHaveLength(2);
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "Stop",
    session_id: "claude-1",
    cwd,
    stop_hook_active: false,
  });
  await Promise.all([first, second]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[0]!.writes.filter((input) => input === "\u001b")).toHaveLength(2);
  expect(session.status).toBe("ready");
});

test.each([
  "login",
  "cancelled paste",
  "cleared paste",
])("C-API-38 checks who owns the composer at 250 ms (%s)", async (owner) => {
  const h = await questionTurnSession();
  await h.idle();
  await h.session.sendMessage("first");
  await h.hook("UserPromptSubmit", { prompt_id: "p1", prompt: "first" });
  await h.idle();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const interrupted = h.session.interrupt();
  const offset = h.pty.writes.length;
  await vi.advanceTimersByTimeAsync(130);
  const control = new AbortController();
  const login = owner === "login";
  const pending = login
    ? expect(h.session.login({ provideCode: () => "unused" })).rejects.toMatchObject({
        code: "session_not_running",
      })
    : expect(
        h.session.sendPrompt("second", { inputTarget: "unchecked", signal: control.signal }),
      ).rejects.toMatchObject({ code: "submission_aborted", details: { dispatchStage: "paste" } });
  await vi.advanceTimersByTimeAsync(10);
  control.abort();
  await vi.advanceTimersByTimeAsync(10);
  const cleared = owner === "cleared paste" ? h.idle() : undefined;
  await vi.advanceTimersByTimeAsync(100);
  await cleared;
  const atRetry = h.pty.writes.slice(offset);
  await h.end("Stop", "p1");
  await interrupted;
  await vi.advanceTimersByTimeAsync(1100);
  vi.useRealTimers();
  await h.session.kill();
  await pending;
  expect(atRetry).toEqual(
    login
      ? ["/login"]
      : ["\x1b[200~second\x1b[201~", "\x15\x0b", ...(owner === "cleared paste" ? ["\x1b"] : [])],
  );
});
