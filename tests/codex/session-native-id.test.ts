/** Codex SessionStart validates live and durable ownership (C-STATE-15). */
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import type { HookObservation } from "../../src/core/hook-observation.ts";
import { startCodex } from "../../src/index.ts";
import { defaultStateDir, readSessionRecord } from "../../src/state/store.ts";
import { installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";

afterEach(resetFakes);
const nativeId = "codex-native-fixture";

async function launch() {
  installFakes();
  const cwd = tempDir();
  const session = await startCodex({ cwd });
  if (!(session instanceof CodexSessionImpl)) throw new Error("Expected a Codex session");
  const hooks: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];
  session.on("hook:SessionStart", (event) => {
    hooks.push(event.session_id);
    return undefined;
  });
  session.on("hookError", ({ category }) => errors.push(category));
  session.on("warning", ({ code }) => warnings.push(code));
  const submit = (session_id: unknown) =>
    ptys.at(-1)!.dispatchHook(session.elwoodSessionId, {
      cwd,
      hook_event_name: "SessionStart",
      source: "startup",
      session_id,
      transcript_path: join(cwd, "test.jsonl"),
    });
  const savedId = () =>
    readSessionRecord(defaultStateDir(cwd), session.elwoodSessionId).codex.resumeId;
  return { session, hooks, errors, warnings, submit, savedId };
}

test.each([
  { order: "empty then valid", ids: ["", nativeId], expected: nativeId, rejected: 1 },
  { order: "valid then empty", ids: [nativeId, ""], expected: nativeId, rejected: 1 },
  { order: "never valid", ids: ["", " ", 42, null], expected: undefined, rejected: 4 },
])("C-STATE-15 SessionStart admission with $order", async ({ ids, expected, rejected }) => {
  const h = await launch();
  try {
    for (const id of ids)
      expect(await h.submit(id)).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    expect(h.hooks).toEqual(expected ? [expected] : []);
    expect(h.errors).toEqual(Array.from({ length: rejected }, () => "invalid_input"));
    expect(h.savedId()).toBe(expected);
    expect(h.session.acceptsRolloutSession(nativeId)).toBe(true);
    expect(h.session.acceptsRolloutSession("foreign")).toBe(expected === undefined);
  } finally {
    await h.session.teardown();
  }
});

test("C-STATE-15 a failed write retains the authenticated owner and lets the same ID retry", async () => {
  const h = await launch();
  const persist = Object.getOwnPropertyDescriptor(h.session, "persist")!;
  try {
    Object.defineProperty(h.session, "persist", {
      value() {
        throw new Error("simulated metadata write failure");
      },
    });
    expect((await h.submit(nativeId)).exitCode).toBe(0);
    expect(h.savedId()).toBeUndefined();
    expect(h.session.acceptsRolloutSession(nativeId)).toBe(true);
    expect(h.session.acceptsRolloutSession("foreign")).toBe(false);
    expect(h.hooks).toEqual([nativeId]);
    expect(h.warnings).toContain("hook_observer_failed");
    Object.defineProperty(h.session, "persist", persist);
    await h.submit("foreign");
    expect(h.savedId()).toBeUndefined();
    await h.submit(nativeId);
    expect(h.savedId()).toBe(nativeId);
  } finally {
    Object.defineProperty(h.session, "persist", persist);
    await h.session.teardown();
  }
});

test("C-STATE-15 metadata capture ignores an empty ID at its own boundary", async () => {
  const h = await launch();
  const observer: HookObservation = { run: vi.fn(), runRejections: vi.fn(), report: vi.fn() };
  try {
    h.session.captureSessionStartMetadata(
      {
        hook_event_name: "SessionStart",
        session_id: "",
        cwd: ".",
        source: "startup",
      },
      observer,
    );
    expect(observer.run).not.toHaveBeenCalled();
    expect(h.session.acceptsRolloutSession(nativeId)).toBe(true);
    expect(h.savedId()).toBeUndefined();
  } finally {
    await h.session.teardown();
  }
});
