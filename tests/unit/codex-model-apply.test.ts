/** Applied Codex thread settings confirm the selected model and effort (PRD §5.3, C-API-24). */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { codexModelApply, codexModelPicker } from "../../src/codex/model-picker.ts";
import { codexChangeNotice } from "../../src/codex/models/change-notice.ts";
import type { observeCodexAppliedSettings } from "../../src/codex/transcript/applied-settings.ts";
import { waitUntilClosed } from "../../src/core/models/close-wait.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";
import { codexPickerCurrentMarkerOnly } from "../helpers/model-pickers.ts";
import { scripted } from "./scripted-terminal.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const reasoning = capturedFrame("codex-0.164.0/model-picker/reasoning");
const target = "gpt-6.1-sol";
const notice = "• Model changed to gpt-6.1-sol medium\n› ";
type Poll = NonNullable<ReturnType<typeof observeCodexAppliedSettings>>;

async function apply(level: string, after: string, poll: Poll, beforeOpen = "") {
  const terminal = scripted(codexPickerCurrentMarkerOnly);
  terminal.onInput = () => {
    terminal.text = terminal.inputs.length === 1 ? level : after;
  };
  const begin = () => {
    if (terminal.inputs.length !== 1)
      throw new Error("Rollout baseline captured at the wrong Enter.");
    return poll;
  };
  const confirm = await codexModelApply(begin)(
    { terminal, submit: async () => {} },
    500,
    target,
    beforeOpen,
  );
  return waitUntilClosed({ terminal }, codexModelPicker, 500, confirm);
}

test.each([
  ["wrong model", { model: "gpt-6-luna", effort: "medium" }],
  ["wrong effort", { model: target, effort: "low" }],
])("C-API-24 a fresh record with the %s vetoes a matching screen notice", async (_, settings) => {
  const failure = expect(apply(reasoning, notice, () => settings)).rejects.toMatchObject({
    code: "model_automation_failed",
  });
  await vi.advanceTimersByTimeAsync(550);
  await failure;
});

test("C-API-24 settings committed just after the notice take precedence", async () => {
  let applied: ReturnType<Poll>;
  const failed = expect(apply(reasoning, notice, () => applied)).rejects.toMatchObject({
    code: "model_automation_failed",
  });
  setTimeout(() => {
    applied = { model: target, effort: "low" };
  }, 110);
  await vi.advanceTimersByTimeAsync(550);
  await failed;
});

test("C-API-24 the selected Extra high row matches the rollout's xhigh effort", async () => {
  const level = reasoning.replace("› 2.", "  2.").replace("  4. Extra high", "› 4. Extra high");
  const result = apply(level, "› ", () => ({ model: target, effort: "xhigh" }));
  await vi.advanceTimersByTimeAsync(550);
  await result;
});

test.each([
  ["missing logged effort", reasoning, { model: target }],
  [
    "unrecognized selected level",
    reasoning.replace("Medium (current)", "Custom (current)"),
    { model: target, effort: "custom" },
  ],
  ["unpainted cursor", reasoning.replace("› 2.", "  2."), { model: target, effort: "medium" }],
])("C-API-24 %s keeps the native screen fallback", async (_, level, settings) => {
  const result = apply(level, notice, () => settings);
  await vi.advanceTimersByTimeAsync(550);
  await result;
});

test.each([
  { model: target },
  { model: target, effort: "custom" },
])("C-API-24 an unfamiliar highlighted level cannot use incomplete or unknown applied effort (%o)", async (settings) => {
  const level = reasoning.replace("Medium (current)", "Custom (current)");
  const failure = expect(apply(level, "› ", () => settings)).rejects.toMatchObject({
    code: "model_automation_failed",
  });
  await vi.advanceTimersByTimeAsync(550);
  await failure;
});

test("C-API-24 a matching rollout alone cannot confirm when the reasoning cursor was absent", async () => {
  const level = reasoning.replace("› 2.", "  2.");
  const failure = expect(
    apply(level, "› ", () => ({ model: target, effort: "medium" })),
  ).rejects.toMatchObject({ code: "model_automation_failed" });
  await vi.advanceTimersByTimeAsync(550);
  await failure;
});

test.each([
  ["an unchanged pre-switch notice", notice, notice, undefined],
  [
    "a superseding notice for the wrong effort",
    "",
    `${notice}\n• Model changed to gpt-6.1-sol low`,
    undefined,
  ],
  ["a mismatch while the rollout is catching up", "", notice, "pending"],
] as const)("C-API-24 %s cannot confirm the selection", async (_name, before, after, observation) => {
  const read: Poll = () => observation;
  const failure = expect(apply(reasoning, after, read, before)).rejects.toMatchObject({
    code: "model_automation_failed",
  });
  await vi.advanceTimersByTimeAsync(550);
  await failure;
});

test("C-API-24 a replaced reasoning dialog never gets an Enter or a rollout reader", async () => {
  const failure = expect(
    apply("› Select Reasoning Level for gpt-6.1-sol", notice, () => undefined),
  ).rejects.toMatchObject({
    code: "model_automation_failed",
  });
  await vi.advanceTimersByTimeAsync(550);
  await failure;
});

test("C-API-24 a new notice survives scrolling until superseded by a later switch", () => {
  const matches = codexChangeNotice(target, "medium", "", notice);
  expect(matches("› ")).toBe(false);
  expect(matches(notice)).toBe(false);
  expect(matches(`${notice}\n${notice}`)).toBe(true);
  expect(matches("› ")).toBe(true);
  expect(matches("• Model changed to gpt-6.1-sol low")).toBe(false);
  expect(matches("› ")).toBe(false);
});
