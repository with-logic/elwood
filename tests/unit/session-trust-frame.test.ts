/** Trust fallback uses the ordinary attention/readiness owner (C-TRUST-01). */
import { afterEach, expect, test, vi } from "vitest";
import {
  claudeScreenFactTableForTrustPolicy,
  claudeTrustClearance,
} from "../../src/claude/screen-table.ts";
import { AttentionWatcher } from "../../src/core/attention.ts";
import type { TrustPromptIdFor } from "../../src/core/trust/prompts.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import type { ElwoodStatusEvidence } from "../../src/core/types.ts";
import { createSessionFrameObserver } from "../../src/runtime/session/frames.ts";
import { createReadinessGate } from "../../src/runtime/session/readiness.ts";
import { bindStartupLifetime } from "../../src/runtime/session/startup-lifetime.ts";
import { SessionStatusEngine } from "../../src/runtime/status-evidence.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";
import { claudeComposer } from "../fixtures/trust-composer.ts";

afterEach(() => vi.useRealTimers());

test("C-TRUST-01 a timer block is observable without a frame, with guards latched first", () => {
  vi.useFakeTimers();
  const engine = new SessionStatusEngine({
    onReady() {},
    emitStatus() {},
    queueRunning() {},
    queueReady() {},
    queueBlocked() {},
    queueClose() {},
    cleanup() {},
  });
  engine.submit("startup_usable");
  const active = {
    closing: new AbortController(),
    bindInitialReadinessHold: vi.fn(),
    terminal: createHeadlessTerminal({ cols: 80, rows: 24 }, () => {}),
    inputBlocking: false,
    automationInputBlocking: false,
    get status() {
      return engine.status;
    },
    submitEvidence: (kind: Parameters<typeof engine.submit>[0], workingVisible = false) =>
      engine.submit(kind, { workingVisible }),
  };
  let attached = false;
  const trust = {
    inputBlocking: true,
    blockedPrompt: undefined as TrustPromptIdFor<"claude"> | undefined,
    dispose: vi.fn(),
    // No trust prompt here was answered, so the backstop leaves its holds as they are.
    get fromBackstop() {
      return this;
    },
  };
  const activity = vi.fn(() => {
    expect(active.inputBlocking).toBe(true);
    expect(active.automationInputBlocking).toBe(true);
  });
  const readiness = createReadinessGate(vi.fn(), false);
  const observe = createSessionFrameObserver(
    {
      turn: new TurnStateWatcher(),
      attention: new AttentionWatcher(),
      table: claudeScreenFactTableForTrustPolicy(true),
      agent: "claude",
      elwoodSessionId: "test",
      emitActivity: activity,
      warnings: { emitWarnings() {} },
    },
    () => (attached ? active : undefined),
    () => trust,
    readiness,
    claudeTrustClearance,
  );
  observe.refresh();
  attached = true;
  observe.refresh();
  expect(vi.getTimerCount()).toBe(0);
  observe.observe({ text: "Do you trust this folder?", title: "" });
  expect(active.automationInputBlocking).toBe(true);
  expect(engine.status).toBe("running");
  trust.blockedPrompt = "workspace_trust";
  observe.refresh();
  expect(engine.status).toBe("blocked");
  expect(activity).toHaveBeenCalledWith(
    expect.objectContaining({ label: "claude-workspace_trust-prompt" }),
  );
  observe.blockOnceLive(active); // already blocked: the startup replay never duplicates attention
  expect(activity).toHaveBeenCalledTimes(1);
  bindStartupLifetime(
    active,
    { ...trust, callerInput: vi.fn(), hostAcceptedTrust: vi.fn() },
    readiness,
  );
  expect(active.bindInitialReadinessHold).toHaveBeenCalledWith(readiness);
  active.closing.abort();
  active.closing.abort();
  observe.refresh();
  expect(trust.dispose).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
  active.terminal.dispose();
});

test("C-TRUST-01 replays a consumed human clear edge when automation finally releases", () => {
  vi.useFakeTimers();
  const queueReady = vi.fn();
  const engine = new SessionStatusEngine({
    onReady() {},
    emitStatus() {},
    queueRunning() {},
    queueReady,
    queueBlocked() {},
    queueClose() {},
    cleanup() {},
  });
  const active = {
    terminal: createHeadlessTerminal({ cols: 80, rows: 24 }, () => {}),
    closing: new AbortController(),
    inputBlocking: false,
    automationInputBlocking: false,
    get status() {
      return engine.status;
    },
    submitEvidence(kind: ElwoodStatusEvidence, workingVisible = false) {
      return engine.submit(kind, { inputBlocked: active.automationInputBlocking, workingVisible });
    },
  };
  const trust = {
    inputBlocking: true,
    blockedPrompt: "workspace_trust" as TrustPromptIdFor<"claude"> | undefined,
    dispose() {},
    // No trust prompt here was answered, so the backstop leaves its holds as they are.
    get fromBackstop() {
      return this;
    },
  };
  const readiness = createReadinessGate(vi.fn(), false);
  const observer = createSessionFrameObserver(
    {
      turn: new TurnStateWatcher(),
      attention: new AttentionWatcher(),
      table: claudeScreenFactTableForTrustPolicy(true),
      agent: "claude",
      elwoodSessionId: "handoff",
      emitActivity() {},
      warnings: { emitWarnings() {} },
    },
    () => active,
    () => trust,
    readiness,
    claudeTrustClearance,
  );
  observer.observe({ text: "Do you trust this folder?", title: "" });
  expect(engine.status).toBe("starting");
  engine.submit("startup_usable");
  observer.blockOnceLive(active);
  expect(engine.status).toBe("blocked");
  // The human gate disappears, but automation still owns input: its clear is ignored.
  trust.blockedPrompt = undefined;
  observer.observe({ text: claudeComposer, title: "" });
  expect(engine.status).toBe("blocked");
  expect(queueReady).not.toHaveBeenCalled();
  expect(engine.decisions().at(-1)).toMatchObject({
    evidence: "blocking_prompt_cleared",
    to: undefined,
  });
  trust.inputBlocking = false;
  observer.refresh();
  expect(engine.status).toBe("ready");
  expect(queueReady).toHaveBeenCalledTimes(1);
  const decisions = engine.decisions().length;
  observer.refresh();
  expect(engine.decisions()).toHaveLength(decisions);
  readiness.ready.cancel();
  active.terminal.dispose();
});
