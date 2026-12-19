/** Construct real permission attention with a fake status and terminal sink (C-ATTN-01/02). */
import { onTestFinished, vi } from "vitest";
import type { ElwoodActivityEvent } from "../../src/core/activity/index.ts";
import { AttentionWatcher } from "../../src/core/attention.ts";
import { observeAttention, withBlockingRules } from "../../src/core/rendered-observers.ts";
import { readScreenFacts, type ScreenFactReading } from "../../src/core/screen-facts.ts";
import { TurnStateWatcher } from "../../src/core/turn-state.ts";
import type { ElwoodSessionStatus, ElwoodStatusEvidence } from "../../src/core/types.ts";
import { PermissionAttention } from "../../src/runtime/session/permission-attention.ts";
import { StopCompletion } from "../../src/runtime/session/stop-completion.ts";
import { decideStatus } from "../../src/runtime/status-evidence.ts";
import { createHeadlessTerminal } from "../../src/terminal/headless.ts";

export function harness<Group = never>(visibility: "public" | "private" = "public") {
  const terminal = createHeadlessTerminal({ cols: 90, rows: 24 }, () => {});
  onTestFinished(() => terminal.dispose());
  const session = {
    status: "running" as ElwoodSessionStatus,
    terminal,
    inputBlocking: false,
    closing: new AbortController(),
    submitEvidence(evidence: ElwoodStatusEvidence, workingVisible = false) {
      const decision = decideStatus(this.status, evidence, { workingVisible });
      if (decision.to) this.status = decision.to;
      return decision;
    },
  };
  const observers = {
    table: { agent: "codex" as const, rules: [], verifiedAgainst: "fixture" },
    agent: "codex" as const,
    elwoodSessionId: "fixture",
    turn: new TurnStateWatcher(),
    attention: new AttentionWatcher(),
    emitActivity: vi.fn<(event: ElwoodActivityEvent) => void>(),
  };
  const generation = new StopCompletion(session);
  const tracker = new PermissionAttention<Group>(
    Object.assign(session, { stopCompletion: generation }),
    observers,
    visibility === "public" ? "approval" : undefined,
  );
  const empty = readScreenFacts(observers.table, { text: "", title: "" });
  function screen(facts: Partial<ScreenFactReading["facts"]> = {}, otherGate = false) {
    const reading = { ...empty, facts: { ...empty.facts, ...facts } };
    const held = tracker.observeScreen(
      otherGate ? withBlockingRules(reading, ["other"]) : reading,
      () => true,
    );
    observeAttention(observers, held, session);
  }
  return { session, tracker, generation, screen, emit: observers.emitActivity };
}
