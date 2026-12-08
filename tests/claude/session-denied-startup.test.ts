/**
 * A readiness hook that fires while a screen on Claude's startup denylist is up marks nothing
 * and writes nothing, before the readiness deadline too, on a start or a resume; Claude's composer after it releases the
 * queued input once. A resumed prompt that quotes an entry above the composer holds nothing, and
 * `login` before the first readiness still answers the login method choice it opened (PRD §5.3,
 * §5.4, C-ATTN-14, C-API-43). Real Claude 2.1.339 fired no hook under its MCP server checklist
 * or text-style picker (`docs/cli-behavior.md`), so the hook stands for a version that would.
 */
import { afterEach, expect, test, vi } from "vitest";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { resumeClaude, startClaude } from "../../src/index.ts";
import { claudeComposer, claudeTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { instructionsLoaded, ready } from "./login-helpers.ts";

const sessions: ClaudeSessionApi[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

const paint = (session: ClaudeSessionApi, bytes: string, pty = 0) =>
  paintSettled(ptys[pty]!, session, bytes);
const capture = (name: string) => capturedFrame(`claude-2.1.339/startup/${name}`).trimEnd();

async function started(): Promise<ClaudeSessionApi> {
  installFakes();
  const session = await startClaude({ cwd: tempDir() });
  sessions.push(session);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  return session;
}

test.each([
  ["MCP server checklist", capture("mcp-servers-100")],
  ["MCP server checklist at 40 columns", capture("mcp-servers-40")],
  ["text-style picker at 40 columns", capture("text-style-40")],
  ["terminal-setup offer", capture("terminal-setup-100")],
  // Its footer makes it a recognized dialog; without that footer only the denylist holds it.
  [
    "API key question without its dialog footer",
    capture("api-key-100").replace("Enter to confirm · Esc to cancel", ""),
  ],
  ["login method choice", capture("login-method-100")],
])("C-ATTN-14 InstructionsLoaded under Claude's %s writes nothing until its composer", async (_, screen) => {
  const session = await started();
  const sent = session.sendMessage("hello");
  await paint(session, tty(screen));
  await ready(session.cwd, session);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[0]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, claudeTty(claudeComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[0]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

test("C-ATTN-14 C-API-43 login before the first readiness answers the login method choice it opened", async () => {
  installFakes();
  const session = await startClaude({ cwd: tempDir() });
  sessions.push(session);
  const enters = () => ptys[0]!.writes.filter((write) => write === "\r").length;
  const loggingIn = session.login({ provideCode: () => "unused", timeoutMs: 30_000 });
  loggingIn.catch(() => {});
  ptys[0]!.emitData(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await expect.poll(enters).toBe(1);
  expect(ptys[0]!.writes).toEqual(["/login", "\r"]);
  const picker = capture("login-method-100");
  ptys[0]!.emitData(`\u001b[2J\u001b[H${tty(picker)}`);
  await expect.poll(enters).toBe(2);
});

/** Claude's composer under a resumed transcript whose prompt (`❯ `) and reply quote entries. */
const quotingTranscript = claudeComposer.replace(
  "\n─",
  "\n❯ Should I answer Yes, I trust this folder?\n\n⏺ Yes.\n\n  Then Choose the text style.\n\n─",
);

/** A Claude session resumed on the second fake PTY, with a message queued before its frames. */
async function resumed() {
  installFakes();
  const cwd = tempDir();
  const original = await startClaude({ cwd });
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    hook_event_name: "UserPromptSubmit",
    session_id: "claude-resume",
    cwd,
    prompt: "existing conversation",
    model: "fixture",
  });
  await original.stop();
  const session = await resumeClaude({ cwd, elwoodSessionId: original.elwoodSessionId });
  sessions.push(session);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  return { session, sent: session.sendMessage("hello") };
}

test("C-ATTN-14 InstructionsLoaded under a listed screen on a resumed Claude writes nothing until its composer", async () => {
  const { session, sent } = await resumed();
  await paint(session, tty(capture("mcp-servers-100")), 1);
  await ptys[1]!.dispatchHook(session.elwoodSessionId, instructionsLoaded(session.cwd));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(ptys[1]!.writes).toEqual([]);
  expect(session.status).not.toBe("ready");
  await paint(session, claudeTty(claudeComposer), 1);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[1]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});

test("C-ATTN-14 a resumed Claude transcript quoting denylist entries above its composer holds nothing", async () => {
  const { session, sent } = await resumed();
  await paint(session, claudeTty(quotingTranscript), 1);
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[1]!.writes).toEqual(["\u001b[200~hello\u001b[201~", "\r"]);
});
