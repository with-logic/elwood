/** Fixtures for ambiguous survivor group identities (PRD §5.3, C-LIFE-10). */
import { vi } from "vitest";
import { DescendantRecord } from "../../src/runtime/shutdown/detached-sweep/record.ts";
import type { ProcessEntry } from "../../src/runtime/shutdown/process-table.ts";
import { hook, LEADER, leaderRow, STARTED_AT } from "./scripted-process-tree.ts";

// 500 ms falls inside the `ps lstart` uncertainty interval on both macOS and Linux.
const ambiguousObservationOffsetMs = 500;
export const ambiguousReadEpochMs = Date.parse(`${STARTED_AT} UTC`) + ambiguousObservationOffsetMs;
export const leader = { ...leaderRow, startedAt: "Sun Oct 25 21:59:00 2026" };
export const parent = hook(10_000_001, { startedAt: leader.startedAt });
export const ambiguousChild = hook(10_000_002, { pgid: parent.pgid, ppid: parent.pid });

/** Record the older parent and any peers before the survivor sweep issues a stop. */
export function recordSurvivorParent(...known: readonly ProcessEntry[]): DescendantRecord {
  vi.spyOn(Date, "now").mockReturnValue(ambiguousReadEpochMs);
  const record = new DescendantRecord();
  record.observeFirst([leader], LEADER, ambiguousReadEpochMs);
  record.observe([leader, parent, ...known], LEADER, ambiguousReadEpochMs);
  return record;
}
