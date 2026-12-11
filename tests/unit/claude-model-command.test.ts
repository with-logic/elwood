/** Session-scoped local command evidence for Claude model selections (PRD §5.3, C-API-24). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createClaudeModelResultObserver } from "../../src/claude/models/command-result.ts";

const source = readFileSync(
  new URL("../fixtures/claude-2.1.345/model-command.jsonl", import.meta.url),
  "utf8",
);
const [command, result] = source
  .trimEnd()
  .split("\n")
  .map((line) => JSON.parse(line)) as [
  { message: { content: string; role: string }; promptId: string; uuid: string },
  { message: { content: string; role: string }; parentUuid: string },
];

const kept = "<local-command-stdout>Kept model as `Sonnet 5.5`</local-command-stdout>";
const system = {
  sessionId: "session",
  isSidechain: false,
  type: "system",
  subtype: "local_command",
  commandRun: { command: "model", args: "" },
  content: kept,
};
const read = () => createClaudeModelResultObserver("session", "claude-haiku-5-5");
test.each([
  ["claude-haiku-5-5", "Haiku 5.5", ""],
  ["haiku", "Haiku 5.5", ""],
  ["opus[1m]", "Opus 5.5 (1M context)", ""],
  ["Sonnet 5.5", "Sonnet 5.5", " with `medium` effort"],
  ["Beta model", "Beta model", ""],
] as const)("C-API-24 accepts a linked /model result for %s shown as %s%s", (target, label, suffix) => {
  const observe = createClaudeModelResultObserver("session", target);
  expect(observe(command)).toBeUndefined();
  expect(
    observe({
      ...result,
      message: {
        role: "user",
        content: `<local-command-stdout>Set model to \`${label}\` for this session only${suffix}</local-command-stdout>`,
      },
    }),
  ).toBe("applied");
});

test.each([
  ["null", null],
  ["assistant row", { ...command, type: "assistant" }],
  ["foreign source", { ...command, rowSource: "harness" }],
  ["missing message", { ...command, message: null }],
  [
    "assistant message",
    { ...command, message: { role: "assistant", content: command.message.content } },
  ],
  ["non-text message", { ...command, message: { role: "user", content: [] } }],
  ["missing UUID", { ...command, uuid: "" }],
  ["missing prompt ID", { ...command, promptId: "" }],
  ["foreign session", { ...command, sessionId: "different" }],
  ["sidechain", { ...command, isSidechain: true }],
] as const)("C-API-24 ignores a %s command", (_variant, entry) => {
  const observe = read();
  expect(observe(entry)).toBeUndefined();
  expect(observe(result)).toBeUndefined();
});

test("C-API-24 ignores unlinked or quoted results for a valid command", () => {
  const observe = read();
  observe(command);
  expect(observe({ ...result, promptId: "another" })).toBeUndefined();
  expect(observe({ ...result, parentUuid: "orphan" })).toBeUndefined();
  const text = result.message.content;
  expect(
    observe({ ...result, message: { role: "user", content: `example: ${text}` } }),
  ).toBeUndefined();
  expect(observe(result)).toBeUndefined();
});

test.each([
  ["claude-sonnet-5-5", "rejected"],
  ["sonnet", "rejected"],
  ["default", undefined],
] as const)("C-API-24 classifies a mismatched %s result as %s", (target, expected) => {
  const observe = createClaudeModelResultObserver("session", target);
  observe(command);
  expect(observe(result)).toBe(expected);
});

test("C-API-24 rejects a linked or system kept-model result", () => {
  const observe = read();
  observe(command);
  expect(observe({ ...result, message: { role: "user", content: kept } })).toBe("rejected");
  expect(observe(system)).toBe("rejected");
});

test.each([
  ["wrong subtype", { ...system, subtype: "notice" }],
  ["missing command", { ...system, commandRun: null }],
  ["different command", { ...system, commandRun: { command: "help", args: "" } }],
  ["nonempty arguments", { ...system, commandRun: { command: "model", args: "sonnet" } }],
  ["non-text output", { ...system, content: 42 }],
  ["unknown output", { ...system, content: "unknown" }],
] as const)("C-API-24 ignores a system result with %s", (_variant, row) => {
  expect(read()(row)).toBeUndefined();
});

test.each([
  ["", undefined],
  [" with `high` effort", "rejected"],
  [" with `medium` effort", "applied"],
] as const)("C-API-24 classifies the effort suffix %j as %s", (suffix, expected) => {
  const receive = createClaudeModelResultObserver("session", "haiku", "medium");
  receive(command);
  expect(
    receive({
      ...result,
      message: {
        role: "user",
        content: result.message.content.replace("only<", `only${suffix}<`),
      },
    }),
  ).toBe(expected);
});

test("C-API-24 a Default marker does not substitute for the requested effort", () => {
  const observe = createClaudeModelResultObserver("session", "default", "medium");
  observe(command);
  expect(
    observe({
      ...result,
      message: {
        role: "user",
        content: result.message.content.replace("Haiku 5.5", "Opus 5.5 (default)"),
      },
    }),
  ).toBeUndefined();
});
