/**
 * An independent reading of Claude's own `/model` picker, its row count and the current
 * model's effort, for the real-CLI listing e2e (C-API-23, C-API-41).
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isRecord } from "../../src/core/predicates.ts";
import { type AgentModelOption, type ClaudeSessionApi, startClaude } from "../../src/index.ts";
import { cleanup, type E2eProject, waitFor } from "./helpers.ts";

/**
 * Opens the picker with raw keys and reads the current model's effort at its initial cursor.
 * Legacy layouts count the last absolute model row plus the `… +K models` hidden below it.
 * Modern layouts expand `More models` and count physical selectable items, subtracting the
 * non-model disclosure. Then cancels with Escape. Raw keys and its own patterns keep it
 * independent of the code it checks; they ignore case, since Claude 2.1.341 draws its hints in
 * lower case. A picker Elwood did not open holds Elwood's own input
 * until the composer is positively clear again,
 * so the session's next model call waits this one out.
 */
export async function readClaudePicker(
  session: ClaudeSessionApi,
): Promise<{ readonly rowCount: number; readonly effortRow: string | undefined }> {
  const screen = () => session.terminal.snapshot().text;
  const kept = () => screen().split("Kept model as").length;
  const before = kept();
  let picker = await openClaudePicker(session);
  const effortRow = /^\s*[○◐●◉◈] .*$/m.exec(picker)?.[0].trim();
  let expanded = false;
  // New Claude counts physical items, including a disclosure. Read its native count
  // independently of production parsing, and only Enter on its explicit expand action.
  while (/^\s*(?:❯\s*)?[▸▾]\s+More models\s*$|^\s*↓ \d+ more\s*$/m.test(picker)) {
    if (/^\s*❯\s*▸\s+More models\s*$/m.test(picker)) {
      assertNativeExpand(picker);
      await session.sendKeys("\r");
      picker = await waitFor(() => {
        const text = screen().slice(screen().lastIndexOf("Select model"));
        return /^\s*❯\s*▾\s+More models\s*$/m.test(text) && /Enter to collapse/i.test(text)
          ? text
          : undefined;
      }, "expanded native Claude catalog");
      expanded = true;
      break;
    }
    const cursor = physicalCursor(picker);
    if (cursor >= physicalCount(picker)) break;
    await session.sendKeys("\u001b[B");
    picker = await waitFor(() => {
      const text = screen().slice(screen().lastIndexOf("Select model"));
      return /Esc to cancel/i.test(text) && physicalCursor(text) === cursor + 1 ? text : undefined;
    }, "native Claude disclosure navigation");
  }
  await session.sendKeys("\u001b");
  await waitFor(() => (kept() > before ? true : undefined), "the picker to close", 10_000);
  const rows = [...picker.matchAll(/^\s*[❯↑↓]?\s*(\d+)\.\s/gm)].map((match) => Number(match[1]));
  const hidden = Number(/…\s*\+(\d+) models?/.exec(picker)?.[1] ?? 0);
  return {
    rowCount: expanded ? physicalCount(picker) - 1 : Math.max(...rows) + hidden,
    effortRow,
  };
}

/** Types /model, submits it after the composer echo, and returns the settled native picker. */
export async function openClaudePicker(session: ClaudeSessionApi): Promise<string> {
  const screen = () => session.terminal.snapshot().text;
  await session.sendKeys("/model");
  await waitFor(() => (/❯ \/model/.test(screen()) ? true : undefined), "/model typed", 10_000);
  await session.sendKeys("\r");
  let previous = "";
  return await waitFor(() => {
    const text = screen();
    const settled = /Esc to cancel/i.test(text) && text === previous;
    previous = text;
    return settled ? text.slice(text.lastIndexOf("Select model")) : undefined;
  }, "a settled claude model picker");
}

function selectableRows(text: string): readonly string[] {
  return text
    .split("\n")
    .filter((line) => /^\s*(?:❯\s*)?(?:\d+\.\s|[▸▾]\s+More models)/.test(line));
}

function physicalCount(text: string): number {
  return (
    Number(/^\s*↑ (\d+) more\s*$/m.exec(text)?.[1] ?? 0) +
    selectableRows(text).length +
    Number(/^\s*↓ (\d+) more\s*$/m.exec(text)?.[1] ?? 0)
  );
}

function physicalCursor(text: string): number {
  return (
    Number(/^\s*↑ (\d+) more\s*$/m.exec(text)?.[1] ?? 0) +
    selectableRows(text).findIndex((line) => /^\s*❯/.test(line)) +
    1
  );
}

function assertNativeExpand(text: string): void {
  if (!/Enter to expand · Esc to cancel/i.test(text))
    throw new Error("Claude's disclosure was not ready to expand");
}

/** The picker's own row count for `project`'s account, read in a fresh session. */
export async function claudePickerRowCount(project: E2eProject): Promise<number> {
  let session: ClaudeSessionApi | undefined;
  try {
    session = await startClaude({ ...project, autotrust: true, hooks: {} });
    await waitFor(() => (session?.status === "ready" ? true : undefined), "claude ready", 60_000);
    return (await readClaudePicker(session)).rowCount;
  } finally {
    await cleanup(session);
  }
}

/**
 * The list is complete AND in picker order: each row carries its own position, so none is
 * missing or out of place, and the last hides nothing below it. A last row the cursor sits
 * on shows `❯` instead of `↓`, so this cannot see rows past it: pair it with a row count.
 */
export function hasCompletePickerOrder(models: readonly AgentModelOption[]): boolean {
  return (
    models.every((model, index) => new RegExp(`^[❯↑↓]?\\s*${index + 1}\\.\\s`).test(model.raw)) &&
    !models.at(-1)?.raw.startsWith("↓")
  );
}

/**
 * The default model saved in the Claude settings the session uses (the suite's private
 * config dir, `claude-home.ts`), which Enter or a number key in the picker would overwrite
 * and a listing must not (§4.5).
 */
export function savedClaudeModel(): unknown {
  const path = join(
    process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"),
    "settings.json",
  );
  if (!existsSync(path)) return undefined;
  const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(settings)) throw new Error(`${path} does not hold a JSON object.`);
  return settings["model"];
}
