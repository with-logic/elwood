/**
 * A host's `answerDialog()` answer to Claude's folder trust question answers it only when it
 * accepts trust: then the answered question holds input until a full backstop after the call,
 * and not from it, once no frame draws the question; one that declines trust answers nothing,
 * so input stays held past the backstop (PRD §5.3, §5.4, C-API-76, C-TRUST-01). The accepted
 * question still holds when the backstop falls, so no screen is reported then. Claude's
 * composer is hidden from trust clearance and configured-composer recognition.
 */
// biome-ignore-all lint/suspicious/noMisplacedAssertion: The tests share their launch steps, which assert as they go.
import { realpathSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { claudeDialogInputGraceMs } from "../../src/claude/dialog-input-grace.ts";
import { setTrustClearanceHiddenForTests } from "../../src/core/trust/clearance-seam.ts";
import { setConfiguredComposerHiddenForTests } from "../../src/runtime/readiness/configured-composer-seam.ts";
import { resetRuntimeSeamsForTests } from "../../src/runtime/seams.ts";
import { claudeComposer, claudeTty } from "../fixtures/trust-composer.ts";
import { claudeWorkspaceTrustScreen } from "../helpers/claude-workspace-trust-screen.ts";
import { backstopMs, paste, start } from "./backstop-harness.ts";
import { ptys, tempDir } from "./helpers.ts";

afterEach(resetRuntimeSeamsForTests);

const held = "held behind the host's answer";
/** The host answers this long after the question, so a backstop after the answer is a later one. */
const answerAfterMs = 5_000;
/** From the re-armed backstop to its paste: the frame's re-read. */
const releaseSettleMs = 100;
/** From the paste to its Enter. */
const enterWithinMs = 4_000;

/** The host answers Claude's trust question with `choice`; its keys are then written. */
async function hostAnswersWith(choice: "Yes" | "No") {
  setConfiguredComposerHiddenForTests(true);
  setTrustClearanceHiddenForTests(true);
  const cwd = realpathSync(tempDir());
  const launched = await start({ cwd, autotrust: false });
  const sent = launched.session.sendMessage(held);
  sent.catch(() => {});
  await launched.paint(claudeWorkspaceTrustScreen(cwd, "yes"));
  expect(launched.statuses).toContain("blocked");
  await vi.advanceTimersByTimeAsync(answerAfterMs);
  const [request] = await launched.session.listDialogs();
  if (request?.kind !== "trust") throw new Error("Expected a verified workspace trust request");
  const picked = request.choices.find(({ label }) => label.startsWith(choice));
  const calledAt = Date.now();
  const navigation = Promise.withResolvers<void>();
  const confirmation = Promise.withResolvers<void>();
  const pty = ptys[0]!;
  const write = pty.write.bind(pty);
  vi.spyOn(pty, "write").mockImplementation((input) => {
    write(input);
    if (input === "\u001b[H") navigation.resolve();
    if (typeof input === "string" && input.endsWith("\r")) confirmation.resolve();
  });
  const answer = launched.session.answerDialog(request.id, picked!.id);
  void answer.catch(() => {});
  // Advance the dialog grace once. The Git proof uses real I/O, so wait for its key
  // without advancing the fake deadline while the filesystem is still pending.
  await vi.advanceTimersByTimeAsync(claudeDialogInputGraceMs);
  if (choice === "No") {
    // Claude moves its selection to No, then confirms it on the repainted question.
    await Promise.race([navigation.promise, answer]);
    expect(launched.writes().at(-1)).toBe("\u001b[H");
    await launched.paint(claudeWorkspaceTrustScreen(cwd, "no"));
  }
  await Promise.race([confirmation.promise, answer]);
  expect(launched.writes().at(-1)).toMatch(/\r$/);
  const answerWriteCount = launched.writes().length;
  await launched.draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  /** Advance the clock to `ms` after the host's call. */
  const sinceCall = (ms: number) => vi.advanceTimersByTimeAsync(calledAt + ms - Date.now());
  return { ...launched, sent, answerWriteCount, sinceCall };
}

test("C-API-76 C-TRUST-01 Claude's trust question the host accepted with answerDialog waits for a verified composer", async () => {
  const { sent, draw, writes, statuses, answerWriteCount, sinceCall } =
    await hostAnswersWith("Yes");
  await sinceCall(backstopMs - 1);
  expect(writes().slice(answerWriteCount)).toEqual([]);
  await sinceCall(backstopMs + releaseSettleMs);
  expect(writes().slice(answerWriteCount)).toEqual([]);
  setTrustClearanceHiddenForTests(false);
  setConfiguredComposerHiddenForTests(false);
  await draw(`\u001b[2J\u001b[H${claudeTty(claudeComposer)}`);
  await vi.advanceTimersByTimeAsync(enterWithinMs);
  await sent;
  expect(writes().slice(answerWriteCount)).toEqual([paste(held), "\r"]);
  expect(statuses).toContain("ready");
});

test("C-API-76 C-TRUST-01 Claude's trust question the host declined with answerDialog keeps holding input", async () => {
  const { writes, statuses, answerWriteCount } = await hostAnswersWith("No");
  await vi.advanceTimersByTimeAsync(3 * backstopMs);
  expect(writes().slice(answerWriteCount)).toEqual([]);
  expect(statuses).not.toContain("ready");
});
