/** Native survey replay for permission attention (C-ATTN-01). */
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { NativePermissionRequests } from "../../src/core/native-permission.ts";

type Row = Record<string, unknown>;
const survey = (file: string): { source: string; name: string; detail: Row }[] =>
  readFileSync(new URL(`../fixtures/${file}.jsonl`, import.meta.url), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
test.each([
  ["claude", "claude-2.1.341/signals/permission.code-mode-on"],
  ["claude", "claude-2.1.341/signals/permission.code-mode-off"],
  ["codex", "codex-0.175.0/signals/approval"],
] as const)("C-ATTN-01 %s closes the permission in %s from its matching tool result", (agent, file) => {
  const events = survey(file);
  const submit = events.find((e) => e.name === "UserPromptSubmit")!.detail;
  const changed = vi.fn();
  const watcher = new NativePermissionRequests(() => submit["session_id"] as string, changed);
  for (const row of events.filter((e) => e.source === "hook")) {
    watcher.beginHook(agent, row.detail)?.(undefined, true);
    if (row.name === "PermissionRequest") break;
  }
  expect(changed.mock.calls).toEqual([[true, "hook"]]);
  const request = events.find((e) => e.name === "PermissionRequest")!.detail;
  const pre = events
    .filter((e) => e.name === "PreToolUse" && e.detail["tool_name"] === request["tool_name"])
    .at(-1)!.detail;
  const record = events.find(
    (e) =>
      e.source === "log" &&
      (agent === "codex"
        ? JSON.stringify(e.detail).includes('"type":"CommandExecution"') &&
          e.name === "event_msg/item_completed"
        : e.name === "user" &&
          JSON.stringify(e.detail).includes(`"tool_use_id":"${pre["tool_use_id"]}"`)),
  )!.detail;
  watcher.observeActivity({
    agent,
    source: "transcript",
    kind: "tool_result",
    label: "tool",
    elwoodSessionId: "elwood",
    raw: { ...record, timestamp: new Date().toISOString() },
    transcriptPath: submit["transcript_path"] as string,
    toolUseId: pre["tool_use_id"] as string,
  });
  expect(changed.mock.calls).toEqual([
    [true, "hook"],
    [false, "transcript"],
  ]);
});
