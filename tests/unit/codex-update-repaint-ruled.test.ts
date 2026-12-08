/**
 * After Elwood's update skip, Codex 0.174 repaints its boot composer between `─` rules. The
 * skip sees that repaint only with the width of the terminal that drew it, which a session's
 * live clearance reads (PRD §5.5, C-CODEX-27, C-CODEX-29).
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { codexComposerClearance } from "../../src/codex/screen/clearance.ts";
import type { CodexClearance } from "../../src/codex/screen/live-clearance.ts";
import { CodexStartupPromptResponder } from "../../src/codex/startup-prompts.ts";
import { repaintGraceMs } from "../../src/codex/update/skip-attempt.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

const offer = capturedFrame("codex-0.172.0/update/offer-standalone-100x30");
const boot = capturedFrame("codex-0.174.0/composer/boot-70");
const clearanceAtWidth = (cols: number): CodexClearance =>
  Object.assign((text: string) => codexComposerClearance(text), { cols: () => cols });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A responder that skipped the offer and was then shown Codex 0.174's boot repaint. */
async function skippedOntoBoot(clearance: CodexClearance) {
  let frame = offer;
  const writes: string[] = [];
  const responder = new CodexStartupPromptResponder(
    "ruled",
    false,
    vi.fn(),
    clearance,
    () => false,
  );
  const show = (text: string) => {
    frame = text;
    const write = (key: string) => void writes.push(key);
    const result = responder.handle(text, write, () => frame, write);
    responder.observeClearance(text);
    return result;
  };
  let settled: unknown;
  void show(offer).outcomes[0]?.settled?.then((value) => {
    settled = value;
  });
  await vi.advanceTimersByTimeAsync(0);
  if (writes.join() !== "2") throw new Error(`the offer took ${JSON.stringify(writes)}`);
  show(boot);
  await vi.advanceTimersByTimeAsync(0);
  return { responder, settled: () => settled };
}

test("C-CODEX-29 C-CODEX-27 a skip that reads the width answers on Codex 0.174's boot repaint", async () => {
  const s = await skippedOntoBoot(clearanceAtWidth(70));
  expect(s.settled()).toBe("answered");
  // The repaint stays the skip's, holding input, until the configured composer.
  expect(s.responder.inputBlocking).toBe(true);
  s.responder.dispose();
});

test.each([
  ["no width", codexComposerClearance],
  ["another width", clearanceAtWidth(71)],
])("C-CODEX-29 C-CODEX-27 with %s the ruled boot repaint is not Codex's", async (_name, clearance) => {
  const s = await skippedOntoBoot(clearance);
  expect(s.settled()).toBeUndefined();
  await vi.advanceTimersByTimeAsync(repaintGraceMs);
  expect(s.settled()).toBe("cancelled");
  s.responder.dispose();
});
