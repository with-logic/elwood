/** A resumed Codex session holds input on unfamiliar startup frames (C-API-76, C-ATTN-11). */
import { afterEach, expect, test, vi } from "vitest";
import {
  type CodexSessionApi,
  type ElwoodActivityEvent,
  resumeCodex,
  startCodex,
} from "../../src/index.ts";
import { codexComposer, codexTty, tty } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { paintSettled } from "../helpers/paint-settled.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

const sessions: CodexSessionApi[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(sessions.splice(0).map((session) => session.teardown()));
  resetFakes();
});

const signIn = capturedFrame("codex-0.171.0/startup/sign-in").trimEnd();

const paint = (session: CodexSessionApi, frame: string) => paintSettled(ptys[1]!, session, frame);

/** A resumed session on the fake PTY's second process, with its clock faked. */
async function resumed(options: { readonly readinessBackstopMs?: number } = {}) {
  installFakes();
  const cwd = tempDir();
  const original = await startCodex({ cwd });
  await ptys[0]!.dispatchHook(original.elwoodSessionId, {
    hook_event_name: "SessionStart",
    session_id: "codex-resume",
    cwd,
    source: "startup",
    model: "fixture",
  });
  await original.stop();
  const session = await resumeCodex({ cwd, elwoodSessionId: original.elwoodSessionId, ...options });
  sessions.push(session);
  const activities: ElwoodActivityEvent[] = [];
  session.on("activity", (event) => activities.push(event));
  // The startup warning gate opens on a real timer before this test takes over the clock.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  vi.useFakeTimers();
  return { session, activities };
}

test("C-API-28 a resumed Codex input loop waits for a recognized composer footer", async () => {
  const { session } = await resumed();
  const queued = session.sendMessage("queued on resume");
  void queued.catch(() => {});
  // A completed turn's captured composer, with a hint the footer grammar doesn't recognize.
  const screen = capturedFrame("codex-0.174.0/composer/after-turn-70")
    .trimEnd()
    .replace("? for shortcuts", "new shortcut hint");
  await paint(session, codexTty(screen));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[1]!.writes).toEqual([]);
  await paint(session, `\u001b[?2004h${codexTty(screen)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[1]!.writes).toEqual([]);
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[1]!.writes).toEqual(["\u001b[200~queued on resume\u001b[201~", "\r"]);
  await queued;
});

test("C-ATTN-11 a resumed Codex session blocks on an unrecognized screen until a verified composer", async () => {
  const { session, activities } = await resumed();
  const sent = session.sendMessage("held behind the screen");
  void sent.catch(() => {});
  await paint(session, tty(signIn));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(session.status).toBe("blocked");
  expect(
    activities.flatMap((event) =>
      event.kind === "attention" || event.kind === "unrecognized_startup"
        ? [`${event.kind} ${event.label}`]
        : [],
    ),
  ).toEqual([
    "attention codex-unrecognized-startup",
    "unrecognized_startup initial_ready_deadline",
  ]);
  expect(ptys[1]!.writes).toEqual([]);
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(500);
  expect(session.status).not.toBe("blocked");
  expect(ptys[1]!.writes.join("")).toContain("held behind the screen");
  await sent;
});

test("C-API-76 C-ATTN-14 a resumed Codex transcript quoting listed phrases above a prompt Elwood does not recognize holds the release", async () => {
  const { session, activities } = await resumed({ readinessBackstopMs: 20_000 });
  const sent = session.sendMessage("held on a resumed screen");
  sent.catch(() => {});
  await paint(session, tty("• Choose Update now, then Trust and continue.\n\n› Ask anything"));
  await vi.advanceTimersByTimeAsync(21_000);
  // The denylist reads the frame's text, so a quoted phrase is held like the screen itself; the
  // backstop reports it, and a person or a configured composer moves it on.
  const labels = activities.filter(({ kind }) => kind === "unrecognized_startup");
  expect(labels.map((event) => (event.kind === "unrecognized_startup" ? event.label : ""))).toEqual(
    ["initial_ready_deadline", "initial_ready_backstop"],
  );
  expect(session.status).toBe("blocked");
  expect(ptys[1]!.writes).toEqual([]);
});

test("C-API-76 a resumed Codex send waits for the verified composer past its backstop", async () => {
  const { session } = await resumed({ readinessBackstopMs: 20_000 });
  const sent = session.sendMessage("sent after resume");
  void sent.catch(() => {});
  await paint(session, tty("Picked up where we left off."));
  await vi.advanceTimersByTimeAsync(21_000);
  expect(ptys[1]!.writes).toEqual([]);
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  await sent;
  expect(ptys[1]!.writes).toEqual(["\u001b[200~sent after resume\u001b[201~", "\r"]);
});

test("C-API-76 a resumed Codex sendPrompt warns and expires without composer evidence", async () => {
  const { session } = await resumed({ readinessBackstopMs: 20_000 });
  const warnings: string[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  await paint(session, tty("Resume needs your answer."));
  const sent = session.sendPrompt("stays with the caller");
  const settled = vi.fn();
  void sent.then(settled, settled);
  const expired = expect(sent).rejects.toMatchObject({ code: "wait_timeout" });
  vi.advanceTimersByTime(119_999);
  await vi.advanceTimersByTimeAsync(0);
  expect(warnings).toEqual(["screen_unrecognized", "initial_ready_backstop"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(warnings).toEqual([
    "screen_unrecognized",
    "initial_ready_backstop",
    "screen_unrecognized",
  ]);
  vi.advanceTimersByTime(479_999);
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toHaveBeenCalledOnce();
  await expired;
  await paint(session, codexTty(codexComposer));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(ptys[1]!.writes).toEqual([]);
});
