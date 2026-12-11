/** Guidance claims its caller ID through a hook under the running turn's ID (PRD §5.4, C-API-70, C-API-71). */
import { expect, onTestFinished, test } from "vitest";
import { normalizeClaudePastedPayload } from "../../src/claude/input-text.ts";
import { normalizeCodexPastedPayload } from "../../src/codex/input-text.ts";
import type { TextSubmissionKind } from "../../src/core/control-queue/traits.ts";
import { DeliveryReceipt, unconfirmed } from "../../src/core/delivery/receipt.ts";
import type { ElwoodDeliveryOutcome } from "../../src/core/delivery/types.ts";
import { PromptSubmissions } from "../../src/runtime/session/prompt-submissions/index.ts";
import { SessionInputOwnership } from "../../src/runtime/session/session-input.ts";
import { claudePasteEnvelope } from "../fixtures/claude-paste.ts";
import { setupTerminalPty } from "../helpers/terminal-pty.ts";

/** A ledger whose running turn `running` already started; `working` is the only empty proof. */
function runningTurn(normalize = normalizeCodexPastedPayload) {
  const writes: (string | Uint8Array)[] = [];
  const { terminal } = setupTerminalPty(undefined, (data) => writes.push(data));
  const input = new SessionInputOwnership(terminal);
  const closing = new AbortController();
  const prompts = new PromptSubmissions(input.caller, closing.signal, normalize);
  const working = {};
  const guard = prompts.guard({
    prepareStaged: () => () => true,
    workingEmptyFrame: () => working,
  });
  onTestFinished(() => {
    closing.abort();
    terminal.dispose();
  });
  const write = async (
    text: string,
    kind: TextSubmissionKind,
    sendId?: string,
    receipt?: DeliveryReceipt,
  ) => {
    const scope = guard.observePaste?.(text, undefined);
    const dispatch = (data: string) => {
      const send = () => input.automated.sendInput(data);
      return scope ? scope(data, send) : send();
    };
    await dispatch(`\x1b[200~${text}\x1b[201~`);
    if (sendId !== undefined) prompts.captureCaller({ text, sendId, kind, receipt })(text);
    await dispatch("\r");
  };
  const hook = (nativePrompt: string, turnId = "running") =>
    prompts.observeNativeSubmit({ turnId, nativePrompt });
  const claudeHook = (
    nativePrompt: string,
    turnId = "running",
    displayedNativeText = nativePrompt,
  ) => prompts.observeNativeSubmit({ turnId, nativePrompt, displayedNativeText });
  hook("the prompt that started the turn");
  const replay = (turnId: string, nativePrompt: string) =>
    prompts.observeNativeSubmit({ turnId, nativePrompt, replayed: true });
  return {
    prompts,
    write,
    writes,
    hook,
    claudeHook,
    replay,
    eligible: () => guard.observePaste?.("next", undefined) !== undefined,
  };
}

test("C-API-70 C-API-71 guidance claims the hook under the running turn's ID once", async () => {
  const { write, hook, eligible } = runningTurn();
  await write(" note ", "guidance", "guidance-1");
  expect(hook("note")).toEqual({
    text: " note ",
    sendId: "guidance-1",
    nativePrompt: "note",
    turnId: "running",
    promptProvenance: { origin: "api", input: "pasted" },
  });
  expect(hook("note")).toBeUndefined();
  await write(" note ", "guidance", "guidance-2");
  expect(hook("note")).toHaveProperty("sendId", "guidance-2");
  expect(eligible()).toBe(true);
});

test.each([
  "message",
  "prompt",
] as const)("C-API-70 C-API-71 a %s cannot claim a hook under an existing ID", async (kind) => {
  const { write, hook, eligible } = runningTurn();
  await write("note", kind, "caller");
  expect(hook("note")).toBeUndefined();
  // The send stays unresolved, so a later paste ends tracking.
  expect(eligible()).toBe(false);
});

test("C-API-71 Claude retires an ordinary wrapped paste under a live reused ID", async () => {
  const { write, claudeHook } = runningTurn(normalizeClaudePastedPayload);
  const displayedBody = "one\n    two\nthree\nfour";
  await write("one\r\n\ttwo\nthree\nfour\n", "message", "caller");
  expect(
    claudeHook(claudePasteEnvelope(displayedBody, "c26a"), "running", displayedBody),
  ).toBeUndefined();
  await write("after", "message", "fresh");
  expect(claudeHook("after", "new-turn")?.sendId).toBe("fresh");
});

test("C-API-71 Claude leaves a pending ordinary send during an unrelated reused hook", async () => {
  const { write, claudeHook } = runningTurn();
  await write("note", "prompt", "caller");
  expect(claudeHook("another prompt")).toBeUndefined();
  expect(claudeHook("note", "new-turn")).toHaveProperty("sendId", "caller");
});

test("C-API-71 C-API-73 a visible replay cannot claim the ID of a later send with the same text", async () => {
  const { write, claudeHook } = runningTurn();
  await write("note", "message", "original");
  expect(claudeHook("note")).toBeUndefined();
  const published: ElwoodDeliveryOutcome[] = [];
  const receipt = new DeliveryReceipt((outcome) => published.push(outcome));
  await write(" note ", "message", "same-text", receipt);
  await receipt.publishAfter(Promise.resolve());
  // With unavailable transcript correlation, the new-ID replay arrives as a visible hook.
  expect(claudeHook("note", "replay-under-a-new-id")).toBeUndefined();
  await Promise.resolve();
  expect(published).toEqual([unconfirmed("unattributed")]);
  await write("different", "guidance", "fresh");
  expect(claudeHook("different", "new-turn")).toHaveProperty("sendId", "fresh");
});

test("C-API-71 retired-prompt history exhaustion ends tracking without evicting replay evidence", async () => {
  const { write, claudeHook } = runningTurn();
  for (let index = 0; index < 64; index += 1) {
    const prompt = `retired prompt ${index}`;
    await write(prompt, "message", `send-${index}`);
    expect(claudeHook(prompt)).toBeUndefined();
  }
  await write("after filling the history", "guidance", "fresh");
  expect(claudeHook("after filling the history", "new-turn")).toHaveProperty("sendId", "fresh");
  await write("one additional retirement", "message", "overflow");
  expect(claudeHook("one additional retirement")).toBeUndefined();
  await write("after exhausting the history", "message", "untracked");
  expect(claudeHook("after exhausting the history", "another-turn")).toBeUndefined();
});

test("C-API-70 C-API-71 a mismatched hook under the running turn's ID ends tracking", async () => {
  const { write, hook, eligible } = runningTurn();
  await write("note", "guidance", "caller");
  expect(hook("Edited. note")).toBeUndefined();
  expect(hook("note")).toBeUndefined();
  expect(eligible()).toBe(false);
});

test("C-API-70 C-API-71 identical guidance written before either hook claims neither", async () => {
  const { write, writes, hook, eligible } = runningTurn();
  await write("note", "guidance", "first");
  await write("note", "guidance", "second");
  expect(writes).toEqual(["\x1b[200~note\x1b[201~", "\r", "\x1b[200~note\x1b[201~", "\r"]);
  expect(eligible()).toBe(false);

  await write("note", "guidance", "later");
  expect(writes.slice(4)).toEqual(["\x1b[200~note\x1b[201~", "\r"]);
  expect(hook("note")).toBeUndefined();
  expect(hook("note")).toBeUndefined();
  expect(hook("note", "new-turn")).toBeUndefined();
});

test("C-API-71 a replay records its turn ID without claiming an identical newer send", async () => {
  const { write, claudeHook, replay } = runningTurn();
  await write("note", "message", "caller");
  expect(replay("replayed-turn", "note")).toBeUndefined();
  expect(claudeHook("note", "replayed-turn")).toBeUndefined();
  expect(claudeHook("note", "new-turn")).toHaveProperty("sendId", "caller");
});

test("C-API-71 a replay with an overlong ID cannot take ownership", async () => {
  const { prompts, write, hook, replay } = runningTurn();
  await write("note", "guidance", "caller");
  const invalidId = "x".repeat(129);
  expect(replay(invalidId, "note")).toBeUndefined();
  prompts.transferGuidanceTurn("running", invalidId);
  expect(hook("note")).toHaveProperty("sendId", "caller");
});

test("C-API-70 C-API-71 a paste without API submission metadata cannot claim a reused ID", async () => {
  const { write, claudeHook, eligible } = runningTurn();
  await write("loop prompt", "message");
  expect(claudeHook("loop prompt")).toBeUndefined();
  expect(eligible()).toBe(false);
});
