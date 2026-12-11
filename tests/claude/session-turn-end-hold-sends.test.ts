/**
 * Two ergonomic sends across an auto-mode turn end, on Claude 2.1.332's captured screens. The
 * first send completes on its `Stop` before awaited input sees an empty composer, so its
 * writer is cancelled with the draft already taken. The second send then finds an idle
 * composer that clear keys would not repaint, after the turn-end hold has kept the screen
 * still. Cleanup releases the taken draft on the writer's own proof, and the second send
 * submits without clear keys (C-API-56, C-ATTN-10, PRD §5.3, §5.8).
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { claudeAutoModeOfferRuleId } from "../../src/claude/auto-mode/offer.ts";
import { pasteSettleDelayMs } from "../../src/core/input/index.ts";
import { isRecord } from "../../src/core/predicates.ts";
import { FALLBACK_QUIET_MS } from "../../src/core/simple/turn/defaults.ts";
import { ClaudeSession } from "../../src/index.ts";
import { isSurveyEntry } from "../e2e/survey/entry.ts";
import { idleScreen, offerScreen, workingText } from "../fixtures/offer-frames.ts";
import { nativeHooks, prepareAdapter, resetAdapters } from "../fixtures/owned-turn/session.ts";
import { advanceUntil } from "../helpers/advance-until.ts";

afterEach(resetAdapters);

const first = "Remember the number 17 for my next message. Reply with only the word OK.";
const second = "Add 25 to the number I asked you to remember. Reply with only the sum.";
const paste = (prompt: string) => `\u001b[200~${prompt}\u001b[201~`;

// The survey scrubs message bodies and identities. Restore them for each owned turn.
const recording = new URL(
  "../fixtures/claude-2.1.341/signals/plain-turn.code-mode-off.jsonl",
  import.meta.url,
);
const entries: unknown[] = readFileSync(recording, "utf8")
  .trimEnd()
  .split("\n")
  .map((line) => JSON.parse(line));
function recorded(source: "log" | "hook", name: string) {
  const entry = entries
    .filter(isSurveyEntry)
    .find((row) => row.source === source && row.name === name);
  if (!(entry && isRecord(entry.detail))) throw new Error(`Missing recorded ${source}/${name}`);
  return entry.detail;
}
const user = recorded("log", "user");
const assistant = recorded("log", "assistant");
const submit = recorded("hook", "UserPromptSubmit");
const stop = recorded("hook", "Stop");

test.each([
  "before",
  "after",
] as const)("C-API-56 C-ATTN-10 a second send follows an auto-mode turn whose idle frame paints %s its first reply", async (paint) => {
  const { helper, cwd } = prepareAdapter("claude");
  const facade = new ClaudeSession({
    cwd,
    permissionMode: "auto",
    initialSize: { cols: 140, rows: 40 },
  });
  const live = await facade.start();
  const pty = helper.ptys[0]!;
  const hooks = nativeHooks("claude", live, cwd, pty);
  const transcript = join(cwd, "transcript.jsonl");
  writeFileSync(transcript, "");
  const claudeSessionMetadata = {
    session_id: "claude-1",
    cwd,
    transcript_path: transcript,
    permission_mode: "auto",
  };
  const submitted: string[] = [];
  const offered: string[] = [];
  facade.on("activity", (event) => {
    if (event.kind === "user_message" && event.source === "hook") submitted.push(event.text);
    if (event.kind === "attention" && event.label === claudeAutoModeOfferRuleId)
      offered.push(event.label);
  });
  const append = (row: Record<string, unknown>) =>
    appendFileSync(transcript, `${JSON.stringify(row)}\n`);
  const submitWorking = async ({ turnId, prompt }: { turnId: string; prompt: string }) => {
    pty.emitData(offerScreen(workingText));
    append({
      ...user,
      cwd,
      sessionId: claudeSessionMetadata.session_id,
      permissionMode: "auto",
      uuid: turnId,
      promptId: turnId,
      turnPromptId: turnId,
      message: { role: "user", content: prompt },
    });
    await hooks.hook({ ...submit, ...claudeSessionMetadata, prompt_id: turnId, prompt });
    // The Stop below arrives while Claude is still visibly working.
    const working = live.terminal.settled();
    await vi.advanceTimersByTimeAsync(1);
    await working;
  };
  const finish = async (turnId: string, text: string, lastAssistantMessage = text) => {
    append({
      ...assistant,
      cwd,
      sessionId: claudeSessionMetadata.session_id,
      uuid: `${turnId}-answer`,
      parentUuid: turnId,
      turnPromptId: turnId,
      message: { role: "assistant", id: turnId, content: [{ type: "text", text }] },
    });
    await hooks.hook({
      ...stop,
      ...claudeSessionMetadata,
      prompt_id: turnId,
      last_assistant_message: lastAssistantMessage,
    });
  };
  let replies: Promise<unknown> | undefined;
  try {
    await hooks.ready();
    pty.emitData(idleScreen);
    await live.waitForStatus((status) => status === "ready", 1_000);
    await live.terminal.settled();
    vi.useFakeTimers();

    let firstFinished = false;
    const firstReply = facade.send(first).then((text) => {
      firstFinished = true;
      return text;
    });
    replies = firstReply.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(pasteSettleDelayMs);
    expect(pty.writes).toContain("\r");
    await submitWorking({ turnId: "turn-1", prompt: first });
    expect(live.status).toBe("running");
    // Claude fires Elwood's `Stop` while it still draws the turn as working.
    // A Stop without answer text leaves the send waiting on transcript catch-up during the repaint.
    await finish("turn-1", "OK", paint === "before" ? "" : "OK");
    if (paint === "before") {
      expect(firstFinished).toBe(false);
      pty.emitData(idleScreen);
    }
    await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
    expect(await firstReply).toBe("OK");
    if (paint === "after") pty.emitData(idleScreen);

    // Only the two pastes and their Enters: no clear keys went to the empty composer.
    const secondReply = facade.send(second);
    replies = secondReply.catch(() => undefined);
    await advanceUntil(() => pty.writes.length >= 4, { timeoutMs: 3_000 });
    expect(pty.writes).toEqual([paste(first), "\r", paste(second), "\r"]);
    await submitWorking({ turnId: "turn-2", prompt: second });
    await finish("turn-2", "42");
    pty.emitData(idleScreen);
    await vi.advanceTimersByTimeAsync(FALLBACK_QUIET_MS);
    expect(await secondReply).toBe("42");
    expect(submitted).toEqual([first, second]);
    expect(offered).toEqual([]);
    expect(pty.writes).toEqual([paste(first), "\r", paste(second), "\r"]);
  } finally {
    vi.useRealTimers();
    await facade.teardown();
    await replies;
  }
});
