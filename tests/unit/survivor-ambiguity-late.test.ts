/** Confirmation of an already stopped group across late reads (PRD §5.3, C-LIFE-10). */
import { afterEach, expect, test, vi } from "vitest";
import { reapRecordedSurvivors } from "../../src/runtime/shutdown/detached-sweep/survivors.ts";
import { hook, scripted, useScriptedHost } from "../helpers/scripted-process-tree.ts";
import {
  ambiguousChild,
  ambiguousReadEpochMs,
  leader,
  parent,
  recordSurvivorParent,
} from "../helpers/survivor-ambiguity.ts";

useScriptedHost();
afterEach(() => vi.restoreAllMocks());

test.each([
  ["same-group member", hook(10_000_003, { pgid: parent.pgid, ppid: ambiguousChild.pid })],
  ["detached descendant", hook(10_000_003, { ppid: ambiguousChild.pid })],
])("C-LIFE-10 a confirmed ambiguous hold does not cover a later %s", async (_name, later) => {
  const lateRead = [parent, ambiguousChild, later];
  const fake = scripted([[parent], [parent, ambiguousChild], lateRead, lateRead]);
  const outcome = await reapRecordedSurvivors(recordSurvivorParent(), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `cont ${parent.pgid}`,
  ]);
});

test("C-LIFE-10 detached zombies and shared processes do not revoke a confirmed hold", async () => {
  const zombie = hook(10_000_003, { ppid: ambiguousChild.pid, zombie: true });
  const shared = hook(10_000_004, { ppid: ambiguousChild.pid, shared: true });
  const fake = scripted([
    [parent],
    [parent, ambiguousChild],
    [parent, ambiguousChild, zombie, shared],
  ]);
  expect(await reapRecordedSurvivors(recordSurvivorParent(), fake.ops)).toBeUndefined();
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `kill ${parent.pgid}`,
  ]);
});

test("C-LIFE-10 a held child still needs its verified parent when another anchor survives", async () => {
  const peer = hook(10_000_003, { pgid: parent.pgid, startedAt: leader.startedAt });
  const fake = scripted([
    [parent, peer],
    [parent, peer, ambiguousChild],
    [peer, { ...ambiguousChild, ppid: 1 }],
  ]);
  const outcome = await reapRecordedSurvivors(recordSurvivorParent(peer), fake.ops);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
  expect(fake.calls).toEqual([
    "list",
    `stop ${parent.pgid}`,
    "list",
    "list",
    `cont ${parent.pgid}`,
  ]);
});

test("C-LIFE-10 a reused parent PID cannot confirm a child while another original anchor survives", async () => {
  const peer = hook(10_000_003, { pgid: parent.pgid, startedAt: leader.startedAt });
  const replacement = { ...parent, startedAt: "Sun Oct 25 22:00:01 2026" };
  const child = { ...ambiguousChild, startedAt: "Sun Oct 25 22:00:03 2026" };
  const fake = scripted([
    [parent, peer],
    [replacement, peer, child],
  ]);
  const outcome = await reapRecordedSurvivors(recordSurvivorParent(peer), {
    ...fake.ops,
    stopGroup(group) {
      fake.ops.stopGroup(group);
      // The first post-stop read sees a timestamp-distinguishable replacement and a young child.
      vi.mocked(Date.now).mockReturnValue(ambiguousReadEpochMs + 3_000);
    },
  });
  expect(fake.calls).toEqual(["list", `stop ${parent.pgid}`, "list", `cont ${parent.pgid}`]);
  expect(outcome?.processGroupIds).toEqual([parent.pgid]);
});

test("C-LIFE-10 a hold that relied on an ambiguous child never authorizes a re-stop", async () => {
  const fake = scripted([[parent], [parent, ambiguousChild], [parent]]);
  const initiallyStopped = fake.ops.listProcesses;
  let reads = 0;
  const outcome = await reapRecordedSurvivors(recordSurvivorParent(), {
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
