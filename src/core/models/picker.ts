/**
 * Shared /model picker automation for adapter sessions.
 * Implements PRD §5.3, §5.7, C-API-23, and C-API-24.
 */

import { delay } from "../delay.ts";
import { elwoodError } from "../errors.ts";
import { arrowDown, arrowUp } from "../input/constants.ts";
import { waitUntilClosed } from "./close-wait.ts";
import { sendPickerInput } from "./input.ts";
import { isOwnCompletePicker } from "./own-picker.ts";
import type { AgentModelOption, ParsedModelPicker } from "./rows.ts";
import type { ModelPickerIo, ModelPickerSpec } from "./spec.ts";
import { modelTarget } from "./target.ts";
import { defaultModelTimeoutMs, openCommandScreen, waitForScreen } from "./tui-screen.ts";
import { selectViewportModel } from "./viewport/move.ts";
import { cursorOption, revealPickerRows } from "./window.ts";

export { isOwnCompletePicker } from "./own-picker.ts";
export type { ModelChangeConfirmation, ModelPickerIo, ModelPickerSpec } from "./spec.ts";

export function pickerTimeout(options?: { readonly timeoutMs?: number }): number {
  return options?.timeoutMs ?? defaultModelTimeoutMs;
}

const escapeKey = "\u001b";
const arrowStepMs = 80;

/**
 * Every row the picker lists, rows outside its window included. Cancels with Escape after the
 * walk, so neither the model nor its effort changes, and returns once the picker is closed.
 */
export async function listPickerModels(
  io: ModelPickerIo,
  spec: ModelPickerSpec,
  timeoutMs: number,
): Promise<readonly AgentModelOption[]> {
  const opening = await openAndParse(io, spec, timeoutMs);
  const { options } = await revealPickerRows(io, spec, opening, { timeoutMs });
  await sendPickerInput(io, escapeKey, isOwnCompletePicker(spec));
  await waitUntilClosed(io, spec, timeoutMs);
  return options;
}

/**
 * Selects `id`, walking a scrolling window only until that row is rendered, then moving to it
 * and applying it with the adapter's own `apply`. An unknown id cancels, and the rejection
 * lists every non-null launch selector the walk saw.
 */
export async function setPickerModel(
  io: ModelPickerIo,
  spec: ModelPickerSpec,
  id: string,
  timeoutMs: number,
): Promise<void> {
  const beforeOpen = io.terminal.snapshot().text;
  const opening = await openAndParse(io, spec, timeoutMs);
  const isTarget = (spec.target ?? modelTarget)(id);
  const ownCompletePicker = isOwnCompletePicker(spec);
  // A row outside a scrolling window is as selectable as a rendered one: walk only until it
  // is rendered. An unknown id walks the whole list to collect available launch selectors.
  const walk = { timeoutMs, found: isTarget };
  const { frame: parsed, options } = await revealPickerRows(io, spec, opening, walk);
  const targetOptionIndex = parsed.options.findIndex(isTarget);
  const targetIsUnlisted = targetOptionIndex === -1;
  const legacyPickerHasNoCursor = parsed.cursorOptionIndex === -1 && parsed.viewport === undefined;
  if (targetIsUnlisted || legacyPickerHasNoCursor) {
    await sendPickerInput(io, escapeKey, ownCompletePicker);
    const reason =
      targetOptionIndex === -1
        ? `Unknown model id "${id}".`
        : "Could not locate the picker cursor.";
    throw elwoodError("model_automation_failed", reason, {
      available: options.map((option) => option.id).filter((id) => id !== null),
    });
  }
  if (parsed.viewport === undefined) {
    const delta = targetOptionIndex - parsed.cursorOptionIndex;
    const key = delta > 0 ? arrowDown : arrowUp;
    for (let step = 0; step < Math.abs(delta); step += 1) {
      await sendPickerInput(io, key, ownCompletePicker);
      await delay(arrowStepMs);
    }
  } else {
    await selectViewportModel(
      io,
      spec,
      { ...parsed, viewport: parsed.viewport },
      isTarget,
      timeoutMs,
    );
  }
  // Settle on the cursor row's identity, not its index: a scrolled Claude window shifts
  // which rows are rendered as the cursor moves, so the target's index changes with it.
  await waitForScreen(
    io.terminal,
    (text) => {
      const cursor = cursorOption(spec.parse(text));
      return cursor !== undefined && isTarget(cursor);
    },
    timeoutMs,
    `${spec.agent} picker cursor on "${id}"`,
    io.signal,
  );
  const confirmation = await spec.apply(io, timeoutMs, id, beforeOpen);
  await waitUntilClosed(io, spec, timeoutMs, confirmation);
}

async function openAndParse(
  io: ModelPickerIo,
  spec: ModelPickerSpec,
  timeoutMs: number,
): Promise<ParsedModelPicker> {
  await openCommandScreen({
    terminal: io.terminal,
    ...(io.signal === undefined ? {} : { signal: io.signal }),
    submit: (signal) => io.submit("/model", signal),
    isOpen: spec.hasPickerHeader,
    timeoutMs,
    label: `${spec.agent} model picker`,
  });
  // The header paints before the rows finish: Claude draws the picker over its slash-command
  // menu, so a frame that merely shows `Select model` can hold three rows above stale
  // commands. Parse only the complete dialog the grammar recognizes as ours, the same guard
  // every key write passes, or a partial list is returned as the catalog. A picker that
  // never completes is not written to here: the transaction's failure cleanup Escapes it
  // once it is recognizable or shows its own window; any other candidate keeps input held.
  const text = await waitForScreen(
    io.terminal,
    isOwnCompletePicker(spec),
    timeoutMs,
    `${spec.agent} model picker rows`,
    io.signal,
  );
  return spec.parse(text);
}
