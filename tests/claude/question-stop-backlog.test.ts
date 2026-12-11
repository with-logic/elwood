/** Stop gives a committed native dismissal precedence across bounded transcript reads. */
import { appendFileSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { ClaudeQuestionAdapter } from "../../src/claude/questions/index.ts";
import { ClaudeTranscriptWatcher } from "../../src/claude/transcript/index.ts";
import type { ElwoodQuestionEvent } from "../../src/index.ts";
import { tmpFile } from "../unit/claude-transcript-helpers.ts";
import { fixture, registry } from "../unit/questions/helpers.ts";
import { nativeHook, singleQuestionToolInput } from "../unit/questions/lifecycle-helpers.ts";
import { disposeQuestionSessions, questionSession } from "./question-session-helpers.ts";

const failed = readFileSync(
  new URL("../fixtures/claude-2.1.345/questions/escape-result.jsonl", import.meta.url),
  "utf8",
);
const chunk = 256 * 1024;
// Discardable, complete JSON records with no activity, exactly one scan budget per 16.
const padding = `"${"x".repeat(chunk - 3)}"\n`;
afterEach(async () => {
  vi.restoreAllMocks();
  await disposeQuestionSessions();
});

test.each([
  "before",
  "after",
] as const)("C-QUESTION-03 Stop honors a failed result %s its captured EOF beyond the first 4 MiB", async (when) => {
  const observe = vi.spyOn(ClaudeTranscriptWatcher.prototype, "observe");
  const h = await questionSession(singleQuestionToolInput, undefined, "question-1");
  const path = tmpFile();
  writeFileSync(path, "");
  const fields = { prompt_id: "prompt-1", transcript_path: path };
  await h.hook("PreToolUse", fields);
  await h.show(fixture("freeform-questions"));
  const [request] = await h.session.listQuestions();
  expect(request).toBeDefined();
  // Drive the Stop passes without a background timer racing the hook IPC.
  const watcher = observe.mock.contexts[0];
  if (!(watcher instanceof ClaudeTranscriptWatcher)) throw new Error("Missing watcher");
  watcher.stop();
  const closed = Promise.withResolvers<ElwoodQuestionEvent>();
  h.session.on("question", (event) => {
    if (event.phase === "closed") closed.resolve(event);
  });
  appendFileSync(path, padding.repeat(33));
  if (when === "before") appendFileSync(path, failed);
  h.session.on("activity", (event) => {
    if (when === "after" && event.kind === "hook_result" && event.hookEventName === "Stop")
      appendFileSync(path, failed);
  });
  await h.hook("Stop", { ...fields, stop_hook_active: false });
  expect(await closed.promise).toMatchObject({
    request,
    reason: when === "before" ? "cancelled" : "unavailable",
  });
  expect(await h.session.listQuestions()).toEqual([]);
});

test("C-CLAUDE-15 C-TURN-01 a Stop without questions finishes one bounded native scan", async () => {
  const h = await questionSession(singleQuestionToolInput);
  const pass = vi.fn(() => false);
  const scan = vi
    .spyOn(ClaudeTranscriptWatcher.prototype, "scan")
    .mockImplementation((onBacklog) => {
      onBacklog?.(pass);
    });
  await h.hook("Stop", { prompt_id: "own", stop_hook_active: false });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(scan).toHaveBeenCalledOnce();
  expect(pass).toHaveBeenCalledOnce();
});
test.each([
  "finish",
  "retire",
] as const)("C-CLAUDE-15 a Stop continuation skips a cursor after %s", (ending) => {
  const path = tmpFile();
  const watcher = new ClaudeTranscriptWatcher("s", () => {});
  writeFileSync(path, "");
  watcher.observe(path);
  appendFileSync(path, padding.repeat(17));
  let more: (() => boolean) | undefined;
  watcher.scan((pass) => {
    more = pass;
  });
  if (ending === "retire") watcher.retire(path);
  else watcher.finish();
  expect(more?.()).toBe(false);
  watcher.stop();
});

test("C-CLAUDE-15 Stop advances past unavailable paths and an exactly full pass", () => {
  const missing = tmpFile();
  const full = tmpFile();
  const later = tmpFile();
  const texts: string[] = [];
  const watcher = new ClaudeTranscriptWatcher("s", (event) => {
    if (event.summary.kind === "assistant_message") texts.push(event.summary.text);
  });
  writeFileSync(missing, "");
  watcher.observe(missing);
  watcher.observe(full);
  watcher.observe(later);
  watcher.observe(tmpFile()); // a path named before creation
  rmSync(missing);
  appendFileSync(full, padding.repeat(16));
  appendFileSync(
    later,
    '{"type":"assistant","message":{"content":[{"type":"text","text":"late"}]}}\n',
  );
  let more: (() => boolean) | undefined;
  watcher.scan((pass) => {
    more = pass;
  });
  expect(texts).toEqual([]);
  expect(more?.()).toBe(false);
  expect(texts).toEqual(["late"]);
  watcher.stop();
});

test("C-CLAUDE-15 an oversized Stop flush falls back at the 64 MiB limit", () => {
  const path = tmpFile();
  const watcher = new ClaudeTranscriptWatcher("s", () => {});
  writeFileSync(path, "");
  watcher.observe(path);
  truncateSync(path, 65 * 1024 * 1024); // sparse, unwritten content with no complete record
  let more: (() => boolean) | undefined;
  watcher.scan((pass) => {
    more = pass;
  });
  let passes = 1;
  do {
    passes++;
  } while (more?.() && passes < 17);
  expect(passes).toBe(16);
  watcher.stop();
});

test("C-QUESTION-03 delayed Stop fallback preserves a successor using the same tool ID", () => {
  const requests = registry();
  const adapter = new ClaudeQuestionAdapter(requests);
  const open = () => {
    adapter.observe(nativeHook());
    adapter.render(fixture("questions"));
    return requests.list()[0];
  };
  const first = open();
  expect(first).toBeDefined();
  const ending = adapter.captureTurnEnd(undefined);
  adapter.observe(nativeHook("PostToolUse"));
  const next = open();
  expect(next).toBeDefined();
  expect(next?.id).not.toBe(first?.id);
  expect(ending.isCurrent()).toBe(false);
  ending.finish();
  expect(requests.list()).toEqual([next]);
});

test("C-CLAUDE-15 Stop reads a truncated prefix once while preserving subsequent appends", () => {
  const path = tmpFile();
  const watcher = new ClaudeTranscriptWatcher("s", (event) => {
    if (event.summary.kind === "assistant_message") texts.push(event.summary.text);
  });
  const texts: string[] = [];
  writeFileSync(path, padding.repeat(2));
  watcher.observe(path);
  writeFileSync(
    path,
    '{"type":"assistant","message":{"content":[{"type":"text","text":"rewound"}]}}\n',
  );
  watcher.scan(() => {
    throw new Error("Unexpected backlog");
  });
  expect(texts).toEqual(["rewound"]);
  appendFileSync(
    path,
    '{"type":"assistant","message":{"content":[{"type":"text","text":"next"}]}}\n',
  );
  watcher.scan();
  expect(texts).toEqual(["rewound", "next"]);
  watcher.stop();
});
