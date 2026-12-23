/**
 * Shape-only composer and choice evidence for native input-loop readiness, read from structure
 * and never from vendor words (PRD §5.3, C-API-28).
 */
import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { claudeFencedComposer } from "../../src/claude/composer/fenced.ts";
import { codexStatusSlotFilled } from "../../src/codex/screen/status-slot.ts";
import { nativeComposerCheck } from "../../src/runtime/readiness/input-loop-ready.ts";
import { numberedOptionListBelowMarker } from "../../src/runtime/readiness/option-list.ts";
import { claudeComposer } from "../fixtures/trust-composer.ts";
import { capturedFrame } from "../helpers/captured-frames.ts";

const rule = "─".repeat(40);
const codex180 = readFileSync(
  new URL("../fixtures/codex-0.180.0/display-name-composer.txt", import.meta.url),
  "utf8",
).trimEnd();

test.each([
  ["no caret row", "just text\n  1. quoted", false],
  ["a numbered row on the caret", "› 1. Allow\n  2. Deny", true],
  ["a numbered row beneath the caret", "› pick\n  1. Allow", true],
  ["a numbered row above the caret in its block", "  9. Terra\n›    Luna", true],
  ["a numbered list past a blank row above", "  1. quoted reply\n\n› Ask Codex", false],
  ["a caret with no numbered row", "› Ask Codex\n  GPT-6 high", false],
])("C-API-28 numbered choice: %s", (_name, frame, expected) => {
  expect(numberedOptionListBelowMarker(frame, /^[›»](?:\s|$)/)).toBe(expected);
});

test.each([
  ["the 0.180 capture", codex180, true],
  ["the 0.180 capture renamed", codex180.replace("GPT-6.3 Astra high", "Foo-9 Bar turbo"), true],
  ["the 0.174 boot composer", capturedFrame("codex-0.174.0/composer/boot-70").trimEnd(), false],
  ["the 0.164 boot composer", capturedFrame("codex-0.164.0/boot/boot-composer").trimEnd(), false],
  ["no composer row", "  GPT-6 high · /tmp", false],
  ["a numbered choice on the caret", "› 1. Allow\n  GPT-6 high · /tmp", false],
  ["a status row without the 0.174 rule", "› Ask\n  anything at all", true],
  ["a status row under the 0.174 rule", "› Ask\n────\n  anything at all", true],
  ["only the hint under the 0.174 rule", "› Ask\n────\n  ? for shortcuts", false],
  ["the composer as the last row", "  history\n› Ask Codex", false],
])("C-API-28 Codex status slot: %s", (_name, frame, expected) => {
  expect(codexStatusSlotFilled(frame)).toBe(expected);
});

test.each([
  ["the captured composer", claudeComposer, true],
  ["new footer words", claudeComposer.replace("don't ask on", "turbo mode on"), true],
  ["a named top rule", `${rule} Asker ─\n❯ \n${rule}\n  ⏸ manual mode on`, true],
  ["a wrapped draft", `${rule}\n❯ line one\n  line two\n${rule}\n  mode`, true],
  ["no caret row", `${rule}\n${rule}`, false],
  ["the caret on the first row", `❯ \n${rule}`, false],
  ["an indented caret", `${rule}\n  ❯ Keep going\n${rule}`, false],
  ["no rule above", `text\n❯ \n${rule}`, false],
  ["no rule below", `${rule}\n❯ \n  mode`, false],
  ["a numbered choice beneath", `${rule}\n❯ \n${rule}\n  1. Yes`, false],
  ["an unnumbered menu", " Proceed?\n\n ❯ Keep going\n   Stop here", false],
])("C-API-28 Claude fenced composer: %s", (_name, frame, expected) => {
  expect(claudeFencedComposer(frame)).toBe(expected);
});

type Evidence = Parameters<typeof nativeComposerCheck>[0];
const loopComposer = (evidence: Partial<Evidence> = {}, accepts = () => true) => {
  const warnUnrecognized = vi.fn();
  const composer = nativeComposerCheck(
    {
      configured: (frame) => frame === "known",
      inputLoopComposer: (frame) => frame !== "plain",
      preInputScreen: (frame) => frame === "boot",
      ...evidence,
    },
    accepts,
    warnUnrecognized,
  );
  return { composer, warnUnrecognized };
};

test("C-API-28 a recognized composer needs no native signal and warns nothing", () => {
  const { composer, warnUnrecognized } = loopComposer({}, () => false);
  expect(composer("known")).toBe(true);
  expect(warnUnrecognized).not.toHaveBeenCalled();
});

test("C-API-28 an unrecognized composer counts on the native signal alone and warns once", () => {
  const { composer, warnUnrecognized } = loopComposer();
  expect(composer("new")).toBe(true);
  expect(composer("new")).toBe(true);
  expect(warnUnrecognized).toHaveBeenCalledTimes(1);
});

const holds: readonly (readonly [string, Partial<Evidence>, string, boolean])[] = [
  ["no native signal", {}, "new", false],
  ["no composer structure", {}, "plain", true],
  ["a pre-input screen", {}, "boot", true],
  ["a native dialog", { inputLoopHold: () => true }, "new", true],
  ["a declined startup menu", { automatedPrompt: () => true }, "new", true],
];
test.each(
  holds,
)("C-API-28 %s keeps an unrecognized composer from counting", (_name, evidence, frame, signal) => {
  const { composer, warnUnrecognized } = loopComposer(evidence, () => signal);
  expect(composer(frame)).toBe(false);
  expect(warnUnrecognized).not.toHaveBeenCalled();
});
