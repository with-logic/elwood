/** Session-scoped local command evidence for Claude model selections (PRD §5.3, C-API-24). */
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { claudeModelCommandResult } from "../../src/claude/models/command-result.ts";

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
const read = () => claudeModelCommandResult("session", "claude-haiku-5-5");
test("C-API-24 accepts a linked /model result naming the requested model and optional effort", () => {
  for (const [target, label, suffix] of [
    ["claude-haiku-5-5", "Haiku 5.5", ""],
    ["haiku", "Haiku 5.5", ""],
    ["opus[1m]", "Opus 5.5 (1M context)", ""],
    ["Sonnet 5.5", "Sonnet 5.5", " with `medium` effort"],
    ["Beta model", "Beta model", ""],
  ] as const) {
    const observe = claudeModelCommandResult("session", target);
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
  }
});

test("C-API-24 cannot confirm a quoted /model command, unlinked result, sidechain, previous session or assistant", () => {
  const observe = read();
  for (const entry of [
    null,
    { ...command, type: "assistant" },
    { ...command, rowSource: "harness" },
    { ...command, message: null },
    { ...command, message: { role: "assistant", content: command.message.content } },
    { ...command, message: { role: "user", content: [] } },
    { ...command, uuid: "" },
    { ...command, promptId: "" },
    { ...command, sessionId: "different" },
    { ...command, isSidechain: true },
  ]) {
    expect(observe(entry)).toBeUndefined();
    expect(observe(result)).toBeUndefined();
  }
  observe(command);
  expect(observe({ ...result, promptId: "another" })).toBeUndefined();
  expect(observe({ ...result, parentUuid: "orphan" })).toBeUndefined();
  const text = result.message.content;
  expect(
    observe({ ...result, message: { role: "user", content: `example: ${text}` } }),
  ).toBeUndefined();
  expect(observe(result)).toBeUndefined();
});

test("C-API-24 a mismatched or kept model is a rejection; an unresolvable default still needs the screen", () => {
  for (const [target, expected] of [
    ["claude-sonnet-5-5", "rejected"],
    ["sonnet", "rejected"],
    ["default", undefined],
  ] as const) {
    const observe = claudeModelCommandResult("session", target);
    observe(command);
    expect(observe(result)).toBe(expected);
  }
  const observe = read();
  observe(command);
  expect(observe({ ...result, message: { role: "user", content: kept } })).toBe("rejected");
  expect(observe(system)).toBe("rejected");
  for (const row of [
    { ...system, subtype: "notice" },
    { ...system, commandRun: null },
    { ...system, commandRun: { command: "help", args: "" } },
    { ...system, commandRun: { command: "model", args: "sonnet" } },
    { ...system, content: 42 },
    { ...system, content: "unknown" },
  ])
    expect(observe(row)).toBeUndefined();
});

test("C-API-24 an explicit effort must agree and a missing effort leaves verification to the screen", () => {
  for (const [suffix, expected] of [
    ["", "unknown"],
    [" with `high` effort", "rejected"],
    [" with `medium` effort", "applied"],
  ]) {
    const receive = claudeModelCommandResult("session", "haiku", "medium");
    receive(command);
    expect(
      receive({
        ...result,
        message: {
          role: "user",
          content: result.message.content.replace("only<", `only${suffix}<`),
        },
      }) ?? "unknown",
    ).toBe(expected);
  }
});
