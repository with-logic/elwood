/** Bound attribution for delayed verified starts (C-API-31). */
import { afterEach, expect, test, vi } from "vitest";
import { CodexInputConfirmation } from "../../src/codex/session/input-confirmation.ts";
import { RolloutStartAttribution } from "../../src/codex/session/rollout-start-attribution.ts";
import type { PreparedPaste } from "../../src/core/input/paste-guard.ts";
import type { SessionWarningSink } from "../../src/core/warnings/session.ts";

test("C-API-31 an identified start anchors the rollout after older Enters overflow", () => {
  const starts = new RolloutStartAttribution();
  for (let i = 0; i < 64; i++) starts.add({});
  const anchor = { turnId: "known" };
  const pending = {};
  starts.add(anchor);
  starts.add(pending);
  expect(starts.observe("unknown", true)).toBe("ambiguous");
  expect(starts.observe("known", true)).toBe(anchor);
  expect(starts.observe("known", true)).toBe("ambiguous");
  expect(starts.observe("current", true)).toBe(pending);
});

test("C-API-31 a write failure withdraws only a start without acceptance evidence", () => {
  const starts = new RolloutStartAttribution();
  const pending = {};
  const confirmed = { turnId: "confirmed" };
  starts.add(pending);
  starts.add(confirmed);
  expect(starts.withdraw(pending)).toBe(true);
  expect(starts.withdraw(pending)).toBe(false);
  expect(starts.withdraw(confirmed)).toBe(false);
  expect(starts.observe("known-current-or-ended", false)).toBe("ambiguous");
  expect(starts.observe("confirmed", false)).toBe(confirmed);
  expect(starts.observe("external", true)).toBeUndefined();
});

test("C-API-31 naming a screen-confirmed turn keeps its staged guidance recovery", async () => {
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "codex",
    closing: new AbortController(),
    emitWarnings() {},
  });
  const send = monitor.observePaste((_data, dispatch) => dispatch(), "first", false);
  await send("\r", () => {});
  monitor.observeWorking();
  const recovery = monitor.captureRecovery({ revoked: () => false }, true);
  monitor.observeVerifiedRootStart("first-turn");
  expect(recovery.revoked()).toBe(false);
});

afterEach(() => vi.useRealTimers());

function monitorFixture() {
  vi.useFakeTimers();
  const emitWarnings = vi.fn<SessionWarningSink["emitWarnings"]>();
  const monitor = new CodexInputConfirmation({
    elwoodSessionId: "codex",
    closing: new AbortController(),
    emitWarnings,
  });
  async function enter(text: string) {
    const prepared: PreparedPaste = {};
    const retry = monitor.captureRecovery({ revoked: () => false }, false, prepared);
    const send = monitor.observePaste((_data, dispatch) => dispatch(), text, false, prepared);
    await send("\r", () => {});
    return retry;
  }
  return { monitor, enter, emitWarnings };
}

test("C-API-31 a verified earlier Enter settles only its own timer and retry", async () => {
  const { monitor, enter, emitWarnings } = monitorFixture();
  const earlier = await enter("earlier");
  const later = await enter("later");
  monitor.observeVerifiedRootStart("earlier-turn");
  expect(earlier.revoked()).toBe(true);
  expect(later.revoked()).toBe(false);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-31 an accepted submit echo anchors a full attribution window", async () => {
  const { monitor, enter } = monitorFixture();
  for (let i = 0; i < 64; i++) await enter("old");
  await enter("anchor");
  monitor.observeSubmit("anchor-turn", "anchor");
  monitor.observeVerifiedRootStart("anchor-turn");
  const later = await enter("next");
  monitor.observeVerifiedRootStart("next-turn");
  expect(later.revoked()).toBe(true);
});

test("C-API-31 an empty echo ID cannot use a later Enter's verified start", async () => {
  const { monitor, enter } = monitorFixture();
  await enter("first");
  monitor.observeSubmit("", "first");
  const later = await enter("next");
  monitor.observeVerifiedRootStart("next-turn");
  expect(later.revoked()).toBe(true);
});

test("C-API-31 a failed write cannot restore a predecessor that ended during forwarding", async () => {
  const { monitor, enter } = monitorFixture();
  monitor.observeWorking();
  const send = monitor.observePaste((_data, dispatch) => dispatch(), "failed", false);
  await expect(
    send("\r", () => {
      monitor.turnEnded();
      throw new Error("write");
    }),
  ).rejects.toThrow("write");
  const retry = await enter("next");
  monitor.observeVerifiedRootStart("previous");
  expect(retry.revoked()).toBe(false);
  monitor.observeVerifiedRootStart("next");
  expect(retry.revoked()).toBe(true);
});

test("C-API-31 an unattributed fresh start revokes recovery before Enter", () => {
  const { monitor } = monitorFixture();
  const recovery = monitor.captureRecovery({ revoked: () => false }, false, {});
  monitor.observeVerifiedRootStart("external-turn");
  expect(recovery.revoked()).toBe(true);
});

test("C-API-31 a confirmed draft keeps the next Enter pending after the earlier Stop", async () => {
  const { monitor, enter, emitWarnings } = monitorFixture();
  monitor.observeSubmit("B", "older");
  const draft = await enter("same");
  monitor.turnEnded();
  monitor.observeVerifiedRootStart("C");
  expect(draft.revoked()).toBe(true);
  const later = await enter("same");
  monitor.observeSubmit("C", "same");
  monitor.observeWorking();
  expect(later.revoked()).toBe(false);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});

test("C-API-31 a failed successor Enter preserves the previous pending Enter", async () => {
  const { monitor, enter, emitWarnings } = monitorFixture();
  const first = await enter("first");
  const failed = monitor.observePaste((_data, dispatch) => dispatch(), "failed", false);
  await expect(
    failed("\r", () => {
      throw new Error("write");
    }),
  ).rejects.toThrow("write");
  monitor.observeVerifiedRootStart("first-turn");
  expect(first.revoked()).toBe(true);
  await enter("later");
  monitor.observeWorking();
  await vi.advanceTimersByTimeAsync(5_000);
  expect(emitWarnings).toHaveBeenCalledOnce();
});
