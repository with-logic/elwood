/** Replay a real Claude 2.1.332 model picker at 100×12 (PRD §5.3, C-API-23/24). */
import { expect, test } from "vitest";
import { claudeModelPicker } from "../../src/claude/model-picker.ts";
import { setPickerModel } from "../../src/core/models/picker.ts";
import { capturedWalk } from "../helpers/captured-frames.ts";
import { io, replay } from "./model-picker-walk-replay.ts";

const walk = capturedWalk("claude-2.1.332/model-picker/walk-12-rows");

test("C-API-24 a one-item Claude window expands More models and switches to the captured last row", async () => {
  const terminal = replay(walk);
  await setPickerModel(io(terminal), claudeModelPicker, "sonnet 4.6", 2_000);
  expect(terminal.inputs).toEqual([...walk.steps.map((step) => step.key), "s"]);
});
