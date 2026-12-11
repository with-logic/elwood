/**
 * With autotrust answering Claude's trust question and its composer hidden from trust clearance
 * and from configured-composer recognition, so the answer is never verified, the answered
 * question holds input until the backstop and not from it, where its screen is reported; a
 * prompt sent meanwhile waits for that release; a recognized dialog in its place still holds,
 * and is no unrecognized screen (PRD §5.3, §5.4, C-API-76, C-TRUST-01).
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The tests share their launch and answer steps, which assert as they go.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { isRecord } from "../../src/core/predicates.ts";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { completeFolderTrustScreenVisible } from "../e2e/trust-screens.ts";
import { claudeLoginSuccess } from "../fixtures/claude-login.ts";
import { nativeFrameOutput, readNativeInputFrame } from "../fixtures/native-input-frame.ts";
import { claudeComposer, claudeTrust, claudeTty } from "../fixtures/trust-composer.ts";
import { startupScreenReports } from "../helpers/backstop-session.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";

import { ptys } from "./helpers.ts";

afterEach(resetRuntimeSeamsForTests);

const held = "held behind Claude's trust answer";
const second = "sent while the answer holds";
const trustQuestion = `${claudeTrust}\n❯ 1. Yes, I trust this folder\n  2. No, exit`;

/** The composer stays visible. Neither trust clearance nor configured readiness recognizes it. */
function startWithUnrecognizedComposer() {
  setConfiguredComposerHiddenForTests(true);
  setTrustClearanceHiddenForTests(true);
  return start({ autotrust: true });
}

/** A session whose trust question autotrust answered, with its composer unrecognized and a message queued. */
async function answered() {
  const launched = await startWithUnrecognizedComposer();
  const sent = launched.session.sendMessage(held);
  // A test that leaves the prompt up tears the session down with this send still queued.
  sent.catch(() => {});
  await launched.paint(trustQuestion);
  // Autotrust answers this numbered question with Yes's number.
  expect(launched.writes()).toEqual(["1\r"]);
  return { ...launched, sent, trustAnswerWriteCount: launched.writes().length };
}

test("C-E2E-09 without autotrust Claude leaves the recorded affirmative choice to the caller", async () => {
  const { session, paint, writes } = await start({ autotrust: false, name: "Question Asker" });
  await paint(capturedFrame("claude-2.1.310/folder-trust-no").trimEnd());
  await vi.advanceTimersByTimeAsync(backstopMs);
  expect(completeFolderTrustScreenVisible(session.terminal.snapshot().text)).toBe(true);
  expect(session.status).toBe("blocked");
  expect(writes()).toEqual([]);
});

test("C-E2E-09 C-TRUST-01 autotrust clears the native gate for a named Claude session", async () => {
  const named = readNativeInputFrame(
    new URL("../fixtures/claude-2.1.310/named-empty-input.json", import.meta.url),
  );
  const { session, paint, draw, writes, warnings } = await start({
    name: "Question Asker",
    initialSize: { cols: named.cols, rows: named.rows },
    autotrust: true,
  });
  expect(ptys[0]!.options.args.join(" ")).toContain("--name 'Question Asker'");
  await paint(capturedFrame("claude-2.1.310/folder-trust-no").trimEnd());
  expect(session.status).not.toBe("ready");
  const navigate = "\u001b[H\u001b[B";
  expect(writes()).toEqual([navigate]);
  await paint(capturedFrame("claude-2.1.310/folder-trust-yes").trimEnd());
  await vi.advanceTimersByTimeAsync(100);
  expect(writes()).toEqual([navigate, `${navigate}\r`]);
  await draw(nativeFrameOutput(named));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(warnings.some(({ code }) => code === "initial_ready_backstop")).toBe(false);
  const screen = session.terminal.snapshot().text;
  expect(screen).toMatch(/^[─━]{3,} Question Asker [─━]\s*$/m);
  expect(completeFolderTrustScreenVisible(screen)).toBe(false);
  expect(session.status).toBe("ready");
});

test("C-E2E-52 C-API-76 Claude waits for a composer after trust and releases the next turn after Stop", async () => {
  const { session, draw, paint, statuses, warnings, writes, activities } =
    await startWithUnrecognizedComposer();
  const sent = session.sendMessage(held);
  void sent.catch(() => {});
  let writesAtBackstop: readonly string[] | undefined;
  session.on("warning", ({ code }) => {
    if (code === "initial_ready_backstop") writesAtBackstop = [...writes()];
  });
  const submitHooks: string[] = [];
  session.on("hook", (hook) => {
    if (hook.hook_event_name === "UserPromptSubmit") submitHooks.push(hook.prompt);
  });
  await paint(capturedFrame("claude-2.1.310/folder-trust-no").trimEnd());
  const navigate = "\u001b[H\u001b[B";
  expect(writes()).toEqual([navigate]);
  await paint(capturedFrame("claude-2.1.310/folder-trust-yes").trimEnd());
  await vi.advanceTimersByTimeAsync(100);
  const trustWrites = [navigate, `${navigate}\r`];
  expect(writes()).toEqual(trustWrites);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(backstopMs - 101);
  expect(writes()).toEqual(trustWrites);
  expect(statuses).not.toContain("ready");
  expect(warnings.filter((w) => w.code === "initial_ready_backstop")).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(writesAtBackstop).toEqual(trustWrites);
  await vi.advanceTimersByTimeAsync(500);
  expect(writes()).toEqual(trustWrites);
  setTrustClearanceHiddenForTests(false);
  setConfiguredComposerHiddenForTests(false);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(writes()).toEqual([...trustWrites, paste(held), "\r"]);
  await sent;
  expect(statuses).toContain("ready");
  expect(startupScreenReports(activities)).toEqual([
    "initial_ready_backstop",
    "initial_ready_deadline",
  ]);

  // This survey contains two completed prompts with distinct native prompt IDs.
  const recording = new URL(
    "../fixtures/claude-2.1.341/signals/model-and-effort.code-mode-off.jsonl",
    import.meta.url,
  );
  const turns = readFileSync(recording, "utf8")
    .trimEnd()
    .split("\n")
    .flatMap((line) => {
      const entry: unknown = JSON.parse(line);
      return isSurveyEntry(entry) &&
        entry.source === "hook" &&
        isRecord(entry.detail) &&
        (entry.name === "UserPromptSubmit" || entry.name === "Stop")
        ? [entry.detail]
        : [];
    });
  expect(turns.map((hook) => hook["hook_event_name"])).toEqual([
    "UserPromptSubmit",
    "Stop",
    "UserPromptSubmit",
    "Stop",
  ]);
  const transcript = join(session.cwd, "session.jsonl");
  writeFileSync(transcript, "");
  for (const [index, hook] of turns.entries()) {
    if (index === 2) {
      expect(session.status).toBe("ready");
      const next = session.sendMessage(second);
      await vi.advanceTimersByTimeAsync(500);
      await next;
    }
    const result = await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      ...hook,
      cwd: session.cwd,
      transcript_path: transcript,
      ...(hook["hook_event_name"] === "UserPromptSubmit"
        ? { prompt: index === 0 ? held : second }
        : {}),
    });
    expect(result.exitCode).toBe(0);
  }
  await vi.advanceTimersByTimeAsync(35_000);
  expect(submitHooks).toEqual([held, second]);
  expect(writes()).toEqual([...trustWrites, paste(held), "\r", paste(second), "\r"]);
  expect(warnings.some((w) => w.code === "backstop_input_unconfirmed")).toBe(false);
});

test("C-API-76 a prompt sent while Claude's answered trust question holds input waits for verified composer clearance", async () => {
  const { draw, session, writes, trustAnswerWriteCount } = await answered();
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  session.sendPrompt(second).catch(() => {});
  await vi.advanceTimersByTimeAsync(backstopMs - 1_000);
  expect(writes().slice(trustAnswerWriteCount)).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(writes().slice(trustAnswerWriteCount)).toEqual([]);
  setTrustClearanceHiddenForTests(false);
  setConfiguredComposerHiddenForTests(false);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(1_000);
  // The prompt bypasses the readiness queue and starts a turn (§5.3). The message
  // queued earlier goes out on that turn's Stop, which this fake never sends.
  expect(writes().slice(trustAnswerWriteCount)).toEqual([paste(second), "\r"]);
});

test("C-API-76 C-TRUST-01 a recognized dialog in place of Claude's answered trust question holds input, and is no unrecognized screen", async () => {
  const { paint, statuses, writes, activities, trustAnswerWriteCount } = await answered();
  await paint(claudeLoginSuccess);
  await vi.advanceTimersByTimeAsync(3 * backstopMs);
  expect(writes().slice(trustAnswerWriteCount)).toEqual([]);
  expect(statuses).not.toContain("ready");
  expect(startupScreenReports(activities)).toEqual([]);
});
