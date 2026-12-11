/** Public rollout records and the private actions authorized by a live session (§7A.4). */
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { CodexClipboardCopies } from "../../src/codex/images/clipboard-copies.ts";
import type { CodexSessionImpl } from "../../src/codex/session/instance.ts";
import { onSessionActivity } from "../../src/core/activity/session-observation.ts";
import { onNativeBoundary } from "../../src/core/simple/native-boundary.ts";
import { startCodex } from "../../src/index.ts";
import { becomeReady, installFakes, ptys, resetFakes, rolloutHeader, tempDir } from "./helpers.ts";

afterEach(() => {
  vi.restoreAllMocks();
  resetFakes();
});

const rejected = {
  type: "event_msg",
  payload: { type: "task_complete", turn_id: "turn-1", error: { message: "native rejection" } },
};
const line = `${JSON.stringify(rejected)}\n`;

test.each([
  ["headerless", ""],
  ["different session", rolloutHeader("other")],
  ["current session", rolloutHeader()],
])("%s records stay public while only current records drive actions", async (name, header) => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, header);
  const session = (await startCodex({ cwd })) as CodexSessionImpl;
  const clipboard = vi.spyOn(CodexClipboardCopies.prototype, "observe");
  const release = vi.spyOn(session.turnCommit, "release");
  const boundary = vi.fn();
  const off = onNativeBoundary(session, (outcome) => {
    boundary(outcome);
    throw new Error("private observer failed");
  });
  const observed: string[] = [];
  session.on("codex:transcript", ({ item }) => {
    observed.push("raw");
    Object.assign(item as object, { payload: { type: "test" } });
  });
  session.on("activity", (event) => {
    if (event.source === "transcript") observed.push(event.kind);
  });
  try {
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
    appendFileSync(path, line);
    session.scanTranscript();
    expect(observed[0]).toBe("raw");
    expect(observed).toContain("turn_failure");
    if (name === "current session") {
      expect(clipboard).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledWith("turn-1");
      expect(boundary).toHaveBeenCalledWith(expect.objectContaining({ turnId: "turn-1" }));
    } else {
      expect(clipboard).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
      expect(boundary).not.toHaveBeenCalled();
    }
  } finally {
    off();
    await session.teardown();
  }
});

test("only the established root can switch the attached rollout", async () => {
  installFakes();
  const cwd = tempDir();
  const root = join(cwd, "root.jsonl");
  const child = join(cwd, "child.jsonl");
  writeFileSync(root, rolloutHeader());
  writeFileSync(child, rolloutHeader("child"));
  const session = (await startCodex({ cwd })) as CodexSessionImpl;
  const clipboard = vi.spyOn(CodexClipboardCopies.prototype, "observe");
  const paths: string[] = [];
  session.on("codex:transcript", ({ path }) => paths.push(path));
  try {
    await ptys[0]!.dispatchHook(session.elwoodSessionId, {
      hook_event_name: "UserPromptSubmit",
      cwd,
      prompt: "test",
      turn_id: "early",
      session_id: "child",
      transcript_path: child,
    });
    appendFileSync(child, line);
    session.scanTranscript();
    expect(paths).toEqual([child]);
    expect(clipboard).not.toHaveBeenCalled();
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: root });
    await becomeReady(session.elwoodSessionId, cwd, {
      session_id: "child",
      transcript_path: child,
    });
    appendFileSync(child, line);
    appendFileSync(root, line);
    session.scanTranscript();
    expect(paths).toEqual([child, root]);
    expect(clipboard).toHaveBeenCalledOnce();
    // A smaller valid rollout replays from byte zero. The next append is live again.
    writeFileSync(root, `${rolloutHeader()}{}\n`);
    session.scanTranscript();
    expect(paths.length).toBeGreaterThan(2);
    expect(clipboard).toHaveBeenCalledOnce();
    appendFileSync(root, line);
    session.scanTranscript();
    expect(clipboard).toHaveBeenCalledTimes(2);
  } finally {
    await session.teardown();
  }
});

test.each([
  true,
  false,
])("public listeners cannot alter private normalized activity (matched %s)", async (matched) => {
  installFakes();
  const cwd = tempDir();
  const path = join(cwd, "rollout.jsonl");
  writeFileSync(path, matched ? rolloutHeader() : rolloutHeader("other"));
  const session = (await startCodex({ cwd })) as CodexSessionImpl;
  const seen: string[] = [];
  const privateItems: unknown[] = [];
  const privateQuota: number[] = [];
  session.on("codex:transcript", ({ item, summary }) => {
    seen.push("raw");
    Object.assign(summary, { label: "public summary edit" });
    if (item !== null && typeof item === "object") Object.assign(item, { payload: {} });
  });
  session.on("activity", (event) => {
    if (event.source !== "transcript") return;
    seen.push(event.label);
    if (event.rateLimits?.primary) Object.assign(event.rateLimits.primary, { usedPercent: 88 });
    Object.assign(event, { label: "public edit", raw: null });
  });
  const off = onSessionActivity(session, (event) => {
    if (event.source !== "transcript") return;
    seen.push(`private ${event.label}`);
    privateItems.push(event.raw);
    if (event.rateLimits?.primary) privateQuota.push(event.rateLimits.primary.usedPercent);
  });
  try {
    await becomeReady(session.elwoodSessionId, cwd, { transcript_path: path });
    const records = [
      null,
      false,
      0,
      "plain text",
      ["array", { nested: [1] }],
      {
        type: "event_msg",
        payload: { type: "token_count", rate_limits: { primary: { used_percent: 33 } } },
      },
    ];
    appendFileSync(path, records.map((record) => `${JSON.stringify(record)}\n`).join(""));
    session.scanTranscript();
    const labels = ["unknown", "unknown", "unknown", "unknown", "unknown", "token_count"];
    expect(seen).toEqual(
      labels.flatMap((label) => (matched ? ["raw", label, `private ${label}`] : ["raw", label])),
    );
    expect(privateItems).toEqual(matched ? records : []);
    expect(privateQuota).toEqual(matched ? [33] : []);
    const { quota } = await session.getStats();
    if (matched) expect(quota).toMatchObject({ windows: [{ usedPercent: 33 }] });
    else expect(quota).toEqual({ state: "unavailable" });
  } finally {
    off();
    await session.teardown();
  }
});
