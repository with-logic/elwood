/** Observe forward Codex transcript activity before a resumed CLI reports its path (C-STATE-15). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type CodexHookEventFor, resumeCodex, startCodex } from "../../src/index.ts";
import { currentPtyFactory, setPtyFactoryForTests } from "../../src/runtime/seams.ts";
import { setStartupWaitMsForTests } from "../../src/runtime/startup/index.ts";
import { codexSettingsFixture } from "../helpers/codex-applied-settings-fixture.ts";
import {
  becomeReady,
  finalAnswer,
  installFakes,
  ptys,
  resetFakes,
  rolloutHeader,
  tempDir,
} from "./helpers.ts";

afterEach(resetFakes);

const nativeSessionId = codexSettingsFixture.nativeSessionId;

function line(item: unknown): string {
  return `${JSON.stringify(item)}\n`;
}

async function saveRollout() {
  installFakes();
  const cwd = tempDir();
  const rollout = join(cwd, "rollout.jsonl");
  writeFileSync(rollout, rolloutHeader(nativeSessionId));
  const initial = await startCodex({ cwd });
  try {
    await becomeReady(initial.elwoodSessionId, cwd, {
      session_id: nativeSessionId,
      transcript_path: rollout,
    });
    appendFileSync(rollout, line(finalAnswer("previous launch")));
  } finally {
    await initial.stop();
  }
  return { cwd, rollout, elwoodSessionId: initial.elwoodSessionId };
}

test("C-STATE-15 delivers immediate resumed appends with no path-bearing hook or history", async () => {
  const { rollout, ...resume } = await saveRollout();
  const appended = finalAnswer("appended at PTY spawn");
  const factory = currentPtyFactory();
  setPtyFactoryForTests((options) => {
    appendFileSync(rollout, line(appended));
    return factory(options);
  });
  // A polling interval started at spawn would consume this entry before callers can subscribe.
  setStartupWaitMsForTests(350);
  const session = await resumeCodex(resume);
  const seen: unknown[] = [];
  const activities: unknown[] = [];
  session.on("codex:transcript", ({ item }) => seen.push(item));
  session.on("activity", (event) => {
    if (event.source === "transcript") activities.push(event);
  });
  try {
    await expect.poll(() => seen, { timeout: 3_000 }).toEqual([appended]);
    expect(activities).toEqual([
      expect.objectContaining({ kind: "assistant_message", text: "appended at PTY spawn" }),
    ]);
  } finally {
    await session.teardown();
  }
});

test("C-STATE-15 C-CODEX-23 a subagent hook before the parent hook preserves the resumed rollout", async () => {
  const { rollout, ...resume } = await saveRollout();
  const child = join(resume.cwd, "child.jsonl");
  writeFileSync(child, rolloutHeader("worker"));
  const session = await resumeCodex(resume);
  const seen: unknown[] = [];
  session.on("codex:transcript", ({ item }) => seen.push(item));
  const appended = finalAnswer("resumed parent");
  try {
    await ptys[1]!.dispatchHook(session.elwoodSessionId, {
      cwd: resume.cwd,
      session_id: nativeSessionId,
      turn_id: "turn-2",
      hook_event_name: "SubagentStart",
      transcript_path: child,
      agent_id: "worker",
      agent_type: "explorer",
    } satisfies CodexHookEventFor<"SubagentStart">);
    appendFileSync(child, line(finalAnswer("subagent")));
    appendFileSync(rollout, line(appended));
    await expect.poll(() => seen, { timeout: 3_000 }).toEqual([appended]);
  } finally {
    await session.teardown();
  }
  expect(seen).toEqual([appended]);
});

test("C-STATE-15 an unusable locator falls back to authenticated hook discovery", async () => {
  const { rollout, ...resume } = await saveRollout();
  const { cwd, elwoodSessionId } = resume;
  const locator = join(cwd, ".elwood", "sessions", elwoodSessionId, "codex-rollout.json");
  writeFileSync(locator, line({ path: rollout, nativeSessionId: "unrelated-conversation" }));
  const session = await resumeCodex(resume);
  const seen: unknown[] = [];
  session.on("codex:transcript", ({ item }) => seen.push(item));
  try {
    appendFileSync(rollout, line(finalAnswer("before a path-bearing hook")));
    await ptys[1]!.dispatchHook(elwoodSessionId, {
      hook_event_name: "SessionStart",
      session_id: nativeSessionId,
      transcript_path: rollout,
      cwd,
      source: "startup",
    } satisfies CodexHookEventFor<"SessionStart">);
    const appended = finalAnswer("after a path-bearing hook");
    appendFileSync(rollout, line(appended));
    await expect.poll(() => seen, { timeout: 3_000 }).toEqual([appended]);
  } finally {
    await session.teardown();
  }
});

test("C-CODEX-21 a resume effort keeps the latest verified thread model as a fallback", async () => {
  const { rollout, ...resume } = await saveRollout();
  appendFileSync(rollout, line({ type: "turn_context", payload: { model: "gpt-older" } }));
  appendFileSync(rollout, line({ type: "turn_context", payload: { model: "gpt-thread" } }));
  const session = await resumeCodex({
    ...resume,
    reasoningEffort: "high",
    configOverrides: ['model="gpt-explicit"'],
  });
  try {
    const launch = ptys[1]!.options.args.join(" ");
    expect(launch).toContain(`-c 'model="gpt-thread"' -c 'model="gpt-explicit"'`);
    expect(launch).not.toContain("gpt-older");
  } finally {
    await session.teardown();
  }
});

test("C-CODEX-21 an effort-only resume preserves a recorded model change after the last turn", async () => {
  const { rollout, ...resume } = await saveRollout();
  appendFileSync(rollout, line({ type: "turn_context", payload: { model: "gpt-6-luna" } }));
  const { applied, original } = codexSettingsFixture;
  appendFileSync(rollout, `${applied}\n${original.replaceAll(nativeSessionId, "other-thread")}\n`);
  const session = await resumeCodex({ ...resume, reasoningEffort: "medium" });
  try {
    const launch = ptys[1]!.options.args.join(" ");
    expect(launch).toContain('model="gpt-6-astra"');
    expect(launch).toContain('model_reasoning_effort="medium"');
    expect(launch).not.toContain("gpt-6-luna");
  } finally {
    await session.teardown();
  }
});

test("C-CODEX-21 a bare resume leaves the CLI's model selection alone", async () => {
  const { rollout, ...resume } = await saveRollout();
  appendFileSync(rollout, line({ type: "turn_context", payload: { model: "gpt-thread" } }));
  const session = await resumeCodex(resume);
  try {
    expect(ptys[1]!.options.args.join(" ")).not.toContain('model="gpt-thread"');
  } finally {
    await session.teardown();
  }
});

test.each([
  ["no context", []],
  ["an invalid model ID", [{ type: "turn_context", payload: { model: " " } }]],
] as const)("C-CODEX-21 a resume effort without model evidence forwards only the effort with %s", async (_, records) => {
  const { rollout, ...resume } = await saveRollout();
  for (const record of records) appendFileSync(rollout, line(record));
  const session = await resumeCodex({ ...resume, reasoningEffort: "high" });
  const warnings: string[] = [];
  session.on("warning", ({ code }) => warnings.push(code));
  try {
    const launch = ptys[1]!.options.args.join(" ");
    expect(launch).toContain('model_reasoning_effort="high"');
    expect(launch).not.toContain("model=");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(warnings).toEqual([]);
  } finally {
    await session.teardown();
  }
});
