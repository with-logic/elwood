/** First-record ambiguity cannot authorize a colliding PID/PGID (PRD §5.3, C-LIFE-10). */
import { afterEach, expect, test, vi } from "vitest";
import { DescendantRecord } from "../../src/runtime/shutdown/detached-sweep/record.ts";
import { reapRecordedSurvivors } from "../../src/runtime/shutdown/detached-sweep/survivors.ts";
import { watchDescendants } from "../../src/runtime/shutdown/detached-sweep/watch-descendants.ts";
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

test.each([
  STARTED_AT,
  "unparseable",
])("C-LIFE-10 first ambiguous descendant %s never ages into kill authority", async (startedAt) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(EPOCH);
  const ambiguous = hook(10_000_001, { startedAt });
  const safe = hook(10_000_002, { startedAt: leader.startedAt });
  const record = new DescendantRecord();
  record.observeFirst([leader], LEADER, EPOCH);
  record.observe([leader, ambiguous, safe], LEADER);
  clock.mockReturnValue(EPOCH + 5_000);
  record.observe([leader, ambiguous, safe], LEADER);
  const fake = scripted([[ambiguous, safe]]);
  expect((await reapRecordedSurvivors(record, fake.ops))?.processGroupIds).toEqual([
    ambiguous.pgid,
  ]);
  expect(fake.calls).not.toContain(`stop ${ambiguous.pgid}`);
  expect(fake.calls).toContain(`kill ${safe.pgid}`);
});

test("C-LIFE-10 a slow first record uses its native read-start epoch", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(EPOCH);
  const pending = Promise.withResolvers<readonly (typeof leader)[]>();
  const watch = watchDescendants(LEADER, { listProcesses: () => pending.promise }, () => false);
  clock.mockReturnValue(EPOCH + 5_000);
  const child = hook(10_000_001);
  pending.resolve([leader, child]);
  await watch.firstRead;
  const record = await watch.finish();
  const fake = scripted([[child]]);
  expect((await reapRecordedSurvivors(record, fake.ops))?.processGroupIds).toEqual([child.pgid]);
  expect(fake.calls).toEqual(["list"]);
});

const parent = hook(10_000_001, { startedAt: leader.startedAt });
const born = hook(10_000_002, { pgid: parent.pgid, ppid: parent.pid });

function recorded(...known: readonly (typeof leader)[]): DescendantRecord {
  vi.spyOn(Date, "now").mockReturnValue(EPOCH);
  const record = new DescendantRecord();
  record.observeFirst([leader], LEADER, EPOCH);
  record.observe([leader, parent, ...known], LEADER, EPOCH);
  return record;
}

test("C-LIFE-10 a stopped survivor group can finish reaping newly discovered children", async () => {
  const nextChild = hook(10_000_003, { pgid: parent.pgid, ppid: parent.pid });
  const fake = scripted([[parent], [parent, born, nextChild], [parent, born, nextChild]]);
  expect(await reapRecordedSurvivors(recorded(), fake.ops)).toBeUndefined();
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `kill ${parent.pgid}`,
  ]);
});

test("C-LIFE-10 a known ambiguous child still blocks the first group stop", async () => {
  const fake = scripted([[parent, born]]);
  const outcome = await reapRecordedSurvivors(recorded(born), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual(["list"]);
});

test("C-LIFE-10 an ambiguous child that missed the stop cannot authorize more signals", async () => {
  const fake = scripted([[parent], [parent, born]], {}, new Set([born.pid]));
  const outcome = await reapRecordedSurvivors(recorded(), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual(["list", `stop ${parent.pgid}`, "list", `cont ${parent.pgid}`]);
});

test("C-LIFE-10 a stopped group loses kill authority when the original anchor disappears", async () => {
  const replacement = hook(parent.pid, { ppid: 1 });
  const fake = scripted([[parent], [parent, born], [replacement]]);
  const outcome = await reapRecordedSurvivors(recorded(), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual(["list", `stop ${parent.pgid}`, "list", "list"]);
});

test("C-LIFE-10 one verified parent cannot account for an unrelated ambiguous row", async () => {
  const unrelated = hook(10_000_003, { pgid: parent.pgid, ppid: 1 });
  const record = recorded();
  const fake = scripted([[parent], [parent, born, unrelated]]);
  const outcome = await reapRecordedSurvivors(record, fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual(["list", `stop ${parent.pgid}`, "list", `cont ${parent.pgid}`]);
  expect(record.pids).toContain(unrelated.pid);
});

test("C-LIFE-10 a pre-stop row cannot become a newly discovered child", async () => {
  const spared = { ...born, shared: true };
  const fake = scripted([
    [parent, spared],
    [parent, born],
  ]);
  const outcome = await reapRecordedSurvivors(recorded(spared), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual(["list", `stop ${parent.pgid}`, "list", `cont ${parent.pgid}`]);
});

test.each([
  [false, true],
  [true, false],
])("C-LIFE-10 a shared parent cannot verify a held child (%s before stop, %s after)", async (wasShared, isShared) => {
  const peer = hook(10_000_003, { pgid: parent.pgid, startedAt: leader.startedAt });
  const before = { ...parent, shared: wasShared };
  const after = { ...parent, shared: isShared };
  const fake = scripted([
    [before, peer],
    [after, peer, born],
  ]);
  const outcome = await reapRecordedSurvivors(recorded(peer), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual(["list", `stop ${parent.pgid}`, "list", `cont ${parent.pgid}`]);
});

test("C-LIFE-10 a child's confirmed hold cannot restore lost leader-group ownership", async () => {
  vi.spyOn(Date, "now").mockReturnValue(EPOCH);
  const young = hook(born.pid);
  const moved = { ...young, pgid: LEADER };
  const record = new DescendantRecord();
  record.observeFirst([leader], LEADER, EPOCH);
  record.observe([leader, young], LEADER, EPOCH);
  record.observeLeaderGroup([leader], LEADER, EPOCH);
  const fake = scripted([[leader], [leader, moved]]);
  let reads = 0;
  const outcome = await reapRecordedSurvivors(record, {
    ...fake.ops,
    listProcesses: (ms) => {
      if (++reads === 2) record.markLeaderAuthorityLost(LEADER);
      return fake.ops.listProcesses(ms);
    },
  });
  expect(outcome?.processGroupIds).toEqual([LEADER]);
  expect(fake.calls).toEqual(["list", `stop ${LEADER}`, "list", `cont ${LEADER}`]);
});

test("C-LIFE-10 a held group with an ambiguous child cannot authorize another group's first stop", async () => {
  const detached = hook(10_000_003, { ppid: parent.pid, startedAt: leader.startedAt });
  const after = [parent, born, detached];
  const fake = scripted([[parent], [parent], after, after, after, after]);
  expect(await reapRecordedSurvivors(recorded(), fake.ops)).toBeUndefined();
  expect(fake.calls.slice(0, 7)).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    "list",
    `stop ${detached.pgid}`,
    "list",
  ]);
});
