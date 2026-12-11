/** Session-scoped local command evidence for Claude model selections (PRD §5.3, C-API-24). */
import {
  appendFileSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ClaudeModelCommands } from "../../src/claude/models/command-reader.ts";
import { tempDirForUnit } from "./helpers.ts";

const now = "2026-12-10T12:00:00.000Z";
beforeEach(() => vi.spyOn(Date, "now").mockReturnValue(Date.parse(now)));
afterEach(() => vi.restoreAllMocks());

const source = readFileSync(
  new URL("../fixtures/claude-2.1.345/model-command.jsonl", import.meta.url),
  "utf8",
).replaceAll('{"type"', `{"timestamp":${JSON.stringify(now)},"type"`);
const hook = {
  hook_event_name: "SessionStart",
  source: "startup",
  cwd: "/test",
  session_id: "session",
} as const;
function reader(path: string) {
  const commands = new ClaudeModelCommands(() => undefined);
  commands.observeHook({ ...hook, transcript_path: path });
  return commands;
}

test("C-API-24 reads complete new records after the apply key even if the CLI creates the transcript later", () => {
  const path = join(tempDirForUnit(), "transcript");
  const commands = new ClaudeModelCommands(() => undefined);
  commands.observeHook({ ...hook, transcript_path: path, agent_id: "child" });
  commands.observeHook(hook);
  expect(commands.begin("haiku")).toBeUndefined();
  commands.observeHook({ ...hook, transcript_path: path });
  const capture = commands.begin("haiku")!;
  expect(capture()).toBeUndefined();
  commands.observeHook({ ...hook, transcript_path: path });
  writeFileSync(path, `null\n{"timestamp":false}\nbad json\n${source.trimEnd()}`, { mode: 0o600 });
  expect(capture()).toBe("pending");
  appendFileSync(path, "\n");
  expect(capture()).toBe("applied");
  expect(capture()).toBe("applied");
  commands.observeHook({ ...hook, session_id: "next", transcript_path: path });
  expect(capture()).toBe("applied");
});

test("C-API-24 missing or changed files, partial baselines and old transcript results never confirm a switch", () => {
  const cwd = tempDirForUnit();
  const path = join(cwd, "transcript");
  writeFileSync(path, source);
  const commands = reader(path);
  const capture = commands.begin("haiku")!;
  expect(capture()).toBeUndefined();
  renameSync(path, join(cwd, "previous"));
  writeFileSync(path, source);
  expect(capture()).toBeUndefined();
  expect(capture()).toBeUndefined();
  appendFileSync(path, "partial");
  const afterPartial = commands.begin("haiku")!;
  appendFileSync(path, source);
  expect(afterPartial()).toBeUndefined();
  appendFileSync(path, source);
  expect(afterPartial()).toBe("applied");
  unlinkSync(path);
  symlinkSync(join(cwd, "previous"), path);
  expect(commands.begin("haiku")).toBeUndefined();
});

test("C-API-24 an older file moved onto a missing transcript path is not the live model command", () => {
  const cwd = tempDirForUnit();
  const path = join(cwd, "transcript");
  const old = join(cwd, "old");
  writeFileSync(old, source.replaceAll(now, "2025-01-01T00:00:00.000Z"));
  const capture = reader(path).begin("haiku")!;
  renameSync(old, path);
  expect(capture()).toBeUndefined();
});

test("C-API-24 an unreadable first file cannot become trusted after an apply", () => {
  const cwd = tempDirForUnit();
  const path = join(cwd, "transcript");
  const capture = reader(path).begin("haiku")!;
  symlinkSync(join(cwd, "missing"), path);
  expect(capture()).toBeUndefined();
  unlinkSync(path);
  writeFileSync(path, source);
  expect(capture()).toBeUndefined();
});

test("C-API-24 a persisted native ID and a newly observed main transcript fence older reads", () => {
  const cwd = tempDirForUnit();
  const path = join(cwd, "session");
  const other = join(cwd, "other");
  writeFileSync(path, "");
  writeFileSync(other, "");
  let nativeId = "session";
  const commands = new ClaudeModelCommands(() => nativeId);
  commands.observeHook({ ...hook, session_id: "foreign", transcript_path: other });
  expect(commands.begin("haiku")).toBeUndefined();
  commands.observeHook({ ...hook, transcript_path: path });
  const first = commands.begin("haiku")!;
  appendFileSync(path, source);
  nativeId = "next";
  expect(first()).toBeUndefined();
  commands.observeHook({ ...hook, session_id: nativeId, transcript_path: path });
  nativeId = "session";
  commands.observeHook({ ...hook, transcript_path: other });
  expect(first()).toBeUndefined();
});

test("C-API-24 newer unread transcript bytes withhold an earlier success until the next result is read", () => {
  const path = join(tempDirForUnit(), "session");
  writeFileSync(path, "");
  const capture = reader(path).begin("haiku")!;
  const chunk = `${source}${" ".repeat(256 * 1024 - Buffer.byteLength(source) - 1)}\n`;
  appendFileSync(path, chunk + source.replace("Haiku 5.5", "Sonnet 5.5"));
  expect(capture()).toBe("pending");
  expect(capture()).toBe("rejected");
});

test("C-API-24 delayed results from an earlier switch cannot confirm or reject a new one", () => {
  const path = join(tempDirForUnit(), "session");
  writeFileSync(path, "");
  const capture = reader(path).begin("haiku")!;
  const previous = "2025-01-01T00:00:00.000Z";
  const cancellation = {
    type: "system",
    subtype: "local_command",
    sessionId: "session",
    isSidechain: false,
    timestamp: previous,
    commandRun: { command: "model", args: "" },
    content: "<local-command-stdout>Kept model as `Sonnet 5.5`</local-command-stdout>",
  };
  appendFileSync(path, `${source.replaceAll(now, previous)}${JSON.stringify(cancellation)}\n`);
  expect(capture()).toBeUndefined();
  appendFileSync(path, source);
  expect(capture()).toBe("applied");
});
