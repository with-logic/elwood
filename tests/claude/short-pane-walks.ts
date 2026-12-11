/** Load Claude's 2.1.345 picker operations for the tall and short-pane replays (C-API-23/24/41). */
import { readFileSync } from "node:fs";
import {
  isNonnegativeSafeInteger,
  isOneOf,
  isRecord,
  isStringArray,
} from "../../src/core/predicates.ts";

const pickerKeys = ["/model", "\r", "\x1b[A", "\x1b[B", "\x1b", "s"] as const;
type PickerStep = readonly [key: (typeof pickerKeys)[number], nextFrame: string | null];
export type PickerAction = "list" | `set ${string}`;
type PickerWalk = {
  readonly rows: number;
  readonly action: PickerAction;
  readonly steps: readonly PickerStep[];
};

function isPickerAction(value: unknown): value is PickerAction {
  return value === "list" || (typeof value === "string" && /^set \S+$/.test(value));
}

function readStep(value: unknown, frames: readonly string[], location: string): PickerStep {
  if (!Array.isArray(value) || value.length !== 2 || !isOneOf(value[0], pickerKeys))
    throw new Error(`Invalid picker key or step tuple at ${location}`);
  const [key, index] = value;
  if (index === null) return [key, null];
  const frame = isNonnegativeSafeInteger(index) ? frames[index] : undefined;
  if (frame === undefined) throw new Error(`Invalid frame index at ${location}`);
  return [key, frame];
}

function readWalk(value: unknown, frames: readonly string[], index: number): PickerWalk {
  if (!isRecord(value)) throw new Error(`Invalid picker walk at walks[${index}]`);
  const { rows, action, steps } = value;
  if (
    !isNonnegativeSafeInteger(rows) ||
    rows === 0 ||
    !isPickerAction(action) ||
    !Array.isArray(steps)
  )
    throw new Error(`Invalid picker rows, action or steps at walks[${index}]`);
  return {
    rows,
    action,
    steps: steps.map((step: unknown, i) => readStep(step, frames, `walks[${index}].steps[${i}]`)),
  };
}

function readPickerWalks(file: URL): readonly PickerWalk[] {
  const capture: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!isRecord(capture)) throw new Error(`Invalid picker capture in ${file.pathname}`);
  const { frames, walks } = capture;
  if (!(isStringArray(frames) && Array.isArray(walks)))
    throw new Error(`Missing picker frames or walks in ${file.pathname}`);
  return walks.map((walk: unknown, index) => readWalk(walk, frames, index));
}

export const shortPaneWalks = readPickerWalks(
  new URL("../fixtures/claude-2.1.345/model-picker/short-pane-walks.json", import.meta.url),
);
