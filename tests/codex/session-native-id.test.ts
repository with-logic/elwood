/** Codex SessionStart validates live and durable ownership (C-HOOK-13, C-STATE-04, C-HOOK-22). */
import { mkdirSync, renameSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { ElwoodWarningEvent } from "../../src/core/types.ts";
import { startCodex } from "../../src/index.ts";
import { defaultStateDir, readSessionRecord, sessionDir } from "../../src/state/store.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);
const nativeSessionId = "codex-native-fixture";
const noDecision = { exitCode: 0, stdout: "", stderr: "" };

async function launch() {
  installFakes();
  const cwd = tempDir();
  const stateDir = defaultStateDir(cwd);
  const session = await startCodex({ cwd });
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  const hooks: string[] = [];
  const errors: string[] = [];
  const warnings: ElwoodWarningEvent[] = [];
  session.on("hook:SessionStart", (event) => {
    hooks.push(event.session_id);
    return undefined;
  });
  session.on("hookError", ({ category }) => errors.push(category));
  session.on("warning", (warning) => warnings.push(warning));
  const submit = (session_id: unknown) =>
    ptys.at(-1)!.dispatchHook(session.elwoodSessionId, {
      cwd,
      hook_event_name: "SessionStart",
      source: "startup",
      session_id,
      transcript_path: join(cwd, "test.jsonl"),
    });
  const savedId = () => readSessionRecord(stateDir, session.elwoodSessionId).codex.resumeId;
  const recordPath = join(sessionDir(stateDir, session.elwoodSessionId), "session.json");
  return { session, hooks, errors, warnings, submit, savedId, recordPath };
}

test("C-HOOK-13 an empty SessionStart leaves the valid ID free to bind", async () => {
  const h = await launch();
  try {
    expect(await h.submit("")).toEqual(noDecision);
    expect(h.session.acceptsRolloutSession("foreign")).toBe(true);
    expect(h.savedId()).toBeUndefined();
    expect(await h.submit(nativeSessionId)).toEqual(noDecision);
    expect(h.hooks).toEqual([nativeSessionId]);
    expect(h.errors).toEqual(["invalid_input"]);
    expect(h.savedId()).toBe(nativeSessionId);
    expect(h.session.acceptsRolloutSession(nativeSessionId)).toBe(true);
    expect(h.session.acceptsRolloutSession("foreign")).toBe(false);
  } finally {
    await h.session.teardown();
  }
});

test("C-HOOK-13 an empty SessionStart preserves the already bound ID", async () => {
  const h = await launch();
  try {
    expect(await h.submit(nativeSessionId)).toEqual(noDecision);
    expect(await h.submit("")).toEqual(noDecision);
    expect(h.hooks).toEqual([nativeSessionId]);
    expect(h.errors).toEqual(["invalid_input"]);
    expect(h.savedId()).toBe(nativeSessionId);
    expect(h.session.acceptsRolloutSession(nativeSessionId)).toBe(true);
    expect(h.session.acceptsRolloutSession("foreign")).toBe(false);
  } finally {
    await h.session.teardown();
  }
});

test("C-HOOK-13 no invalid SessionStart can claim the ID", async () => {
  const h = await launch();
  try {
    expect(await h.submit("")).toEqual(noDecision);
    expect(await h.submit(" ")).toEqual(noDecision);
    expect(await h.submit(42)).toEqual(noDecision);
    expect(await h.submit(null)).toEqual(noDecision);
    expect(h.hooks).toEqual([]);
    expect(h.errors).toEqual(["invalid_input", "invalid_input", "invalid_input", "invalid_input"]);
    expect(h.savedId()).toBeUndefined();
    expect(h.session.acceptsRolloutSession(nativeSessionId)).toBe(true);
    expect(h.session.acceptsRolloutSession("foreign")).toBe(true);
  } finally {
    await h.session.teardown();
  }
});

test("C-STATE-04 and C-HOOK-22 a failed write retains ownership and lets the same ID retry", async () => {
  const h = await launch();
  const backup = `${h.recordPath}.backup`;
  try {
    // A directory at the target forces the atomic file rename to fail.
    renameSync(h.recordPath, backup);
    mkdirSync(h.recordPath);
    try {
      expect(await h.submit(nativeSessionId)).toEqual(noDecision);
      expect(h.session.acceptsRolloutSession(nativeSessionId)).toBe(true);
      expect(h.session.acceptsRolloutSession("foreign")).toBe(false);
      expect(h.hooks).toEqual([nativeSessionId]);
      expect(h.warnings.filter(({ code }) => code === "hook_observer_failed")).toEqual([
        expect.objectContaining({ code: "hook_observer_failed", phase: "lifecycle" }),
      ]);
    } finally {
      rmdirSync(h.recordPath);
      renameSync(backup, h.recordPath);
    }
    expect(await h.submit("foreign")).toEqual(noDecision);
    expect(h.savedId()).toBeUndefined();
    expect(await h.submit(nativeSessionId)).toEqual(noDecision);
    expect(h.savedId()).toBe(nativeSessionId);
  } finally {
    await h.session.teardown();
  }
});
