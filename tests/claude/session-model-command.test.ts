/** Replay Claude 2.1.345's session-only /model result after its cache warning (PRD §5.3, C-API-24). */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { capturedFrame } from "../helpers/captured-frames.ts";
import {
  claudeEffortCacheConfirmation,
  claudeHookSwitchConfirmation,
  claudeModelCacheConfirmation341,
  claudePicker,
  claudePickerCursorOnHaiku,
} from "../helpers/model-pickers.ts";
import { start } from "./backstop-harness.ts";
import { ptys } from "./helpers.ts";

const capture = readFileSync(
  new URL("../fixtures/claude-2.1.345/model-command.jsonl", import.meta.url),
  "utf8",
);
// Put the capture's native timestamps on the current fake picker operation.
function records(source = capture) {
  return source.replaceAll(
    '{"type"',
    `{"timestamp":${JSON.stringify(new Date().toISOString())},"type"`,
  );
}
async function driveSelection(target = "haiku", picker = claudePickerCursorOnHaiku) {
  const { session, paint, writes } = await start();
  const path = join(session.cwd, "session.jsonl");
  writeFileSync(path, records());
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "SessionStart",
    session_id: "session",
    cwd: session.cwd,
    source: "startup",
    transcript_path: path,
  });
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "SessionStart",
    session_id: "elsewhere",
    cwd: session.cwd,
    source: "startup",
    transcript_path: join(session.cwd, "wrong.jsonl"),
  });
  await ptys[0]!.dispatchHook(session.elwoodSessionId, {
    hook_event_name: "InstructionsLoaded",
    cwd: session.cwd,
    session_id: "session",
    file_path: "/tmp/CLAUDE.md",
    memory_type: "Project",
    load_reason: "session_start",
  });
  let result: unknown;
  const setting = session.setModel(target, { timeoutMs: 4000 }).then(
    () => {
      result = "applied";
    },
    (e) => {
      result = e;
    },
  );
  await vi.advanceTimersByTimeAsync(350);
  await paint(picker);
  await vi.advanceTimersByTimeAsync(100);
  return { path, paint, writes, setting, result: () => result };
}

test("C-API-24 uses only Claude's /model result written after the final affirmative Enter", async () => {
  const { path, paint, writes, setting, result } = await driveSelection();
  expect(writes().join("")).toContain("/model\r");
  expect(writes().at(-1)).toBe("s");
  appendFileSync(path, records());
  await paint(claudeModelCacheConfirmation341.replaceAll("Sonnet 5.5", "Haiku"));
  await vi.advanceTimersByTimeAsync(100);
  expect(writes().at(-1)).toBe("\r");
  await paint("A running turn has replaced the picker");
  await vi.advanceTimersByTimeAsync(400);
  expect(result()).toBeUndefined();
  appendFileSync(path, records());
  await vi.advanceTimersByTimeAsync(600);
  expect(result()).toBe("applied");
  await setting;
});

test("C-API-24 a later recorded refusal overrides screen fallback before the input queue releases", async () => {
  const { path, paint, setting, result } = await driveSelection();
  await paint("❯ ");
  await vi.advanceTimersByTimeAsync(80);
  expect(result()).toBeUndefined();
  appendFileSync(path, records().replace("Haiku 5.5", "Sonnet 5.5"));
  await vi.advanceTimersByTimeAsync(1_500);
  expect(result()).toMatchObject({ code: "model_automation_failed" });
  await setting;
});

test("C-API-24 a matching result cannot answer a visible human model-switch hook prompt", async () => {
  const { path, paint, writes, setting, result } = await driveSelection();
  await paint(claudeHookSwitchConfirmation);
  appendFileSync(path, records());
  await vi.advanceTimersByTimeAsync(500);
  expect(writes().at(-1)).toBe("s");
  expect(result()).toBeUndefined();
  await paint(
    `⏺ The model warning said\n${claudeModelCacheConfirmation341}\nWorking (esc to interrupt)`,
  );
  await vi.advanceTimersByTimeAsync(600);
  expect(result()).toBe("applied");
  await setting;
});

test("C-API-24 an unfinished native result keeps an apparent idle composer from confirming a switch", async () => {
  const { path, paint, result, setting } = await driveSelection();
  appendFileSync(path, records().trimEnd());
  await paint("❯ ");
  await vi.advanceTimersByTimeAsync(600);
  expect(result()).toBeUndefined();
  appendFileSync(path, "\n");
  await vi.advanceTimersByTimeAsync(600);
  expect(result()).toBe("applied");
  await setting;
});

test("C-API-24 the affirmative effort option must agree with the transcript despite conflicting cache copy", async () => {
  const { path, paint, result, setting } = await driveSelection();
  await paint(claudeEffortCacheConfirmation);
  await vi.advanceTimersByTimeAsync(200);
  appendFileSync(path, records().replace("only<", "only with `high` effort<"));
  await paint("❯ ");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(result()).toMatchObject({ code: "model_automation_failed" });
  await setting;
});

test.each([
  ["matches", " with `medium` effort", "applied"],
  ["omitted", "", "fallback"],
  ["conflicts", " with `low` effort", "rejected"],
])("C-API-24 the command result %s the target effort in Claude's recorded picker", async (_, suffix, outcome) => {
  const frame = capturedFrame("claude-2.1.341/model-picker/tall-opening");
  const { path, paint, result, setting, writes } = await driveSelection("claude-fable-5-2", frame);
  expect(writes().at(-1)).toBe("s");
  appendFileSync(
    path,
    records().replace("Haiku 5.5", "Fable 5.2").replace("only<", `only${suffix}<`),
  );
  await paint("Exited /model during a running turn");
  await vi.advanceTimersByTimeAsync(1_000);
  if (outcome === "fallback") {
    expect(result()).toBeUndefined();
    await paint("❯ ");
    await vi.advanceTimersByTimeAsync(500);
  }
  if (outcome === "rejected") expect(result()).toMatchObject({ code: "model_automation_failed" });
  else expect(result()).toBe("applied");
  await setting;
});

test("C-API-24 the captured Default result confirms the session-only selection without an idle composer", async () => {
  const picker = claudePicker
    .replace("   ❯ 3. Fable", "     3. Fable")
    .replace("     1. Default", "   ❯ 1. Default");
  const { path, paint, writes, setting, result } = await driveSelection("default", picker);
  expect(writes().at(-1)).toBe("s");
  const defaultResult = readFileSync(
    new URL("../fixtures/claude-2.1.345/model-command-default.jsonl", import.meta.url),
    "utf8",
  );
  appendFileSync(path, records(defaultResult));
  await vi.advanceTimersByTimeAsync(500);
  expect(result()).toBeUndefined();

  await paint("Exited /model during a running turn");
  await vi.advanceTimersByTimeAsync(1_000);
  expect(result()).toBe("applied");
  await setting;
});
