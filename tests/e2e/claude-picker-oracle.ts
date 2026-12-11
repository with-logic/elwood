/** Native Claude picker and saved-default observations for the model canary (PRD §12, C-API-24). */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../src/core/predicates.ts";
import type { ClaudeSessionApi } from "../../src/index.ts";
import { waitFor } from "./wait-for.ts";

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

/**
 * The default model saved in the Claude settings the session uses (the suite's private
 * config dir, `claude-home.ts`), which Enter or a number key in the picker would overwrite
 * and a listing must not (§4.5).
 */
export function savedClaudeModel(): unknown {
  const configDir = process.env["CLAUDE_CONFIG_DIR"];
  if (!configDir) throw new Error("The canary requires a private Claude configuration directory");
  const path = join(configDir, "settings.json");
  if (!existsSync(path)) return undefined;
  const settings: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(settings)) throw new Error(`${path} does not hold a JSON object.`);
  return settings["model"];
}
