/** Claude aliases are evidence about the live ledger, including at native receipt races. */
import { expect, test } from "vitest";
import type { ClaudeHookEventFor } from "../../src/claude/hooks/index.ts";
import { ClaudeSubmissionOwners } from "../../src/claude/session/submission-owners.ts";
import { SubmissionLedger } from "../../src/runtime/session/submission-ledger.ts";

function submit(prompt: string, prompt_id: string): ClaudeHookEventFor<"UserPromptSubmit"> {
  return {
    hook_event_name: "UserPromptSubmit",
    session_id: "native",
    cwd: "/workspace",
    prompt,
    prompt_id,
  };
}

function record(id: string, text = "hello") {
  return {
    type: "user",
    uuid: `record-${id}`,
    promptId: id,
    message: { role: "user", content: text },
  };
}

async function enter(ledger: SubmissionLedger, owners: ClaudeSubmissionOwners, text: string) {
  await ledger.forwardEnter((identity) => owners.notePhysicalEnter(identity, text));
}

test("C-HOOK-11 a rejected or stale submit callback cannot claim a successor's identity", async () => {
  const ledger = new SubmissionLedger();
  const owners = new ClaudeSubmissionOwners(ledger);

  const blocked = owners.screenHook(submit("first", "blocked"), false, false)!;
  expect(owners.transcript(record("blocked"), "blocked")).toBeUndefined();
  expect(blocked(true)).toBeUndefined();
  expect(ledger.current).toBeUndefined();

  const pending = owners.screenHook(submit("first", "stale"), false, false)!;
  await enter(ledger, owners, "next");
  expect(pending(false)).toBeUndefined();
  const current = ledger.current;
  expect(owners.screenHook(submit("first", "stale"), false, false)?.(false)).toBeUndefined();
  expect(owners.transcript(record("next", "next"), "next")).toBe(current);
  expect(owners.captureEnd("stale", false)).toBeUndefined();
  expect(owners.captureEnd("next", false)?.current()).toBe(true);
  const older = owners.screenHook(submit("older", "older"), false, false)!;
  const newer = owners.screenHook(submit("newer", "newer"), false, false)!;
  expect(newer(false)).toBeDefined();
  expect(older(false)).toBeUndefined();
});

test("C-HOOK-11 native roots require complete, corroborating evidence", async () => {
  const ledger = new SubmissionLedger();
  const owners = new ClaudeSubmissionOwners(ledger);
  const ignored = [
    [null, "root"],
    [record("root"), undefined],
    [record("root"), "inherited"],
    [{ ...record("root"), type: "assistant" }, "root"],
    [{ ...record("root"), isMeta: true }, "root"],
    [{ ...record("root"), isSidechain: true }, "root"],
    [{ ...record("root"), rowSource: "local" }, "root"],
    [{ ...record("root"), uuid: "" }, "root"],
    [{ ...record("root"), uuid: "x".repeat(1_025) }, "root"],
    [{ ...record("root"), rowSource: "harness" }, "root"],
    [{ ...record("root"), promptSource: "system", origin: false }, "root"],
    [{ ...record("root"), promptSource: "system", origin: { kind: "placeholder" } }, "root"],
  ] as const;
  for (const [item, id] of ignored) expect(owners.transcript(item, id)).toBeUndefined();
  expect(ledger.current).toBeUndefined();

  expect(
    owners.screenHook({ ...submit("hello", "child"), agent_id: "child" }, false, false),
  ).toBeUndefined();
  expect(owners.screenHook(submit("hello", "replay"), true, false)).toBeUndefined();
  expect(owners.screenHook(submit("hello", "x".repeat(1_025)), false, false)).toBeUndefined();
  expect(
    owners.transcript({ ...record("x".repeat(1_025)), uuid: "bounded" }, "x".repeat(1_025)),
  ).toBeUndefined();

  const task = { ...record("task"), promptSource: "system", origin: { kind: "task-notification" } };
  expect(owners.transcript(task, "task")).toBeDefined();
  expect(owners.transcript(task, "task")).toBeUndefined();

  await enter(ledger, owners, "latest");
  owners.noteRawKey(new Uint8Array([13, 10]));
  const raw = { ...record("raw"), rowSource: "ui" };
  expect(owners.transcript(raw, "raw")).toBeDefined();
  expect(owners.captureEnd("task", false)).toBeUndefined();
  expect(owners.captureEnd(undefined, false)).toBeUndefined();
  expect(owners.captureEnd("raw", false)?.current()).toBe(true);
});

test("C-HOOK-11 an initial textless Claude submit and its failure can use the existing Enter", async () => {
  const ledger = new SubmissionLedger();
  const owners = new ClaudeSubmissionOwners(ledger);
  await enter(ledger, owners, "initial");
  const initial = ledger.current;
  expect(owners.screenHook(submit("", "root"), false, false)?.(false)).toBe(initial);
  await enter(ledger, owners, "successor");
  expect(owners.screenHook(submit("", "root"), false, false)?.(false)).toBeUndefined();
  expect(owners.captureEnd("root", false)).toBeUndefined();
});

test("C-HOOK-11 saturated alias and transcript histories withhold uncertain ownership", () => {
  const ledger = new SubmissionLedger();
  const owners = new ClaudeSubmissionOwners(ledger);
  for (let index = 0; index < 1_024; index++) {
    const id = String(index);
    expect(owners.screenHook(submit("turn", id), false, false)?.(false)).toBeDefined();
    owners.captureEnd(id, false)?.complete();
    expect(owners.transcript(record(id), id)).toBeUndefined();
  }
  expect(owners.screenHook(submit("turn", "overflow"), false, false)?.(false)).toBeUndefined();
  expect(
    owners.transcript(
      { ...record("overflow"), promptSource: "system", origin: { kind: "task-notification" } },
      "overflow",
    ),
  ).toBeUndefined();
  expect(owners.captureEnd("overflow", false)).toBeUndefined();
});

test("C-HOOK-11 unresolved ambiguous roots remain bounded even when every submit reuses one ID", () => {
  const ledger = new SubmissionLedger();
  const owners = new ClaudeSubmissionOwners(ledger);
  for (let index = 0; index < 1_024; index++) {
    owners.noteRawKey("\r");
    expect(owners.screenHook(submit("turn", "reused"), false, false)?.(false)).toBeDefined();
  }
  owners.noteRawKey("\r");
  expect(owners.screenHook(submit("turn", "reused"), false, false)?.(false)).toBeUndefined();
  expect(owners.captureEnd("reused", false)).toBeUndefined();
});

test("C-HOOK-11 native admission requires the expected committed owner and no pending Enter", async () => {
  const ledger = new SubmissionLedger();
  const first = ledger.admitNativeStart(undefined)!;
  expect(ledger.admitNativeStart(undefined)).toBeUndefined();
  expect(ledger.owns(first)).toBe(true);
  await ledger.forwardEnter(() => {
    expect(ledger.admitNativeStart(first)).toBeUndefined();
    expect(ledger.owns(first)).toBe(false);
  });
});
