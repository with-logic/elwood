/** Confirmation of an already stopped group across late reads (PRD §5.3, C-LIFE-10). */
import { afterEach, expect, test, vi } from "vitest";
import { DescendantRecord } from "../../src/runtime/shutdown/detached-sweep/record.ts";
import { reapRecordedSurvivors } from "../../src/runtime/shutdown/detached-sweep/survivors.ts";
import {
  hook,
  LEADER,
  leaderRow,
  STARTED_AT,
  scripted,
  useScriptedHost,
} from "../helpers/scripted-process-tree.ts";

useScriptedHost();
const EPOCH = Date.parse(`${STARTED_AT} UTC`) + 500;
const leader = { ...leaderRow, startedAt: "Sun Oct 25 21:59:00 2026" };
afterEach(() => vi.restoreAllMocks());

const parent = hook(10_000_001, { startedAt: leader.startedAt });
const born = hook(10_000_002, { pgid: parent.pgid, ppid: parent.pid });

function recorded(...known: readonly (typeof leader)[]): DescendantRecord {
  vi.spyOn(Date, "now").mockReturnValue(EPOCH);
  const record = new DescendantRecord();
  record.observeFirst([leader], LEADER, EPOCH);
  record.observe([leader, parent, ...known], LEADER, EPOCH);
  return record;
}

test.each([
  ["same-group member", hook(10_000_003, { pgid: parent.pgid, ppid: born.pid })],
  ["detached descendant", hook(10_000_003, { ppid: born.pid })],
])("C-LIFE-10 a confirmed ambiguous hold does not cover a later %s", async (_name, later) => {
  const lateRead = [parent, born, later];
  const fake = scripted([[parent], [parent, born], lateRead, lateRead]);
  const outcome = await reapRecordedSurvivors(recorded(), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `cont ${parent.pgid}`,
  ]);
});

test("C-LIFE-10 a held child still needs its verified parent when another anchor survives", async () => {
  const peer = hook(10_000_003, { pgid: parent.pgid, startedAt: leader.startedAt });
  const fake = scripted([
    [parent, peer],
    [parent, peer, born],
    [peer, { ...born, ppid: 1 }],
  ]);
  const outcome = await reapRecordedSurvivors(recorded(peer), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `cont ${parent.pgid}`,
  ]);
});

test("C-LIFE-10 a hold that relied on an ambiguous child never authorizes a re-stop", async () => {
  const fake = scripted([[parent], [parent, born], [parent]]);
  const initiallyStopped = fake.ops.listProcesses;
  let reads = 0;
  const outcome = await reapRecordedSurvivors(recorded(), {
    ...fake.ops,
    listProcesses: async (ms) => {
      const rows = await initiallyStopped(ms);
      return ++reads === 3 ? rows.map((row) => ({ ...row, stopped: false })) : rows;
    },
  });
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `cont ${parent.pgid}`,
  ]);
});
