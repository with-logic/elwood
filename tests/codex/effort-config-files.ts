/**
 * Config files for Codex sessions whose requested effort comes from the `CODEX_HOME` their
 * launch shell reports (PRD §5.3, C-API-28). Callers restore `CODEX_HOME` after each test.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { useCodexHome } from "../helpers/codex-home.ts";
import { tempDir } from "./helpers.ts";

/** A `CODEX_HOME` holding `files`, named relative to it, for the next launch. */
export function codexHomeWith(files: Readonly<Record<string, string>>): string {
  const home = tempDir();
  for (const [name, text] of Object.entries(files)) writeFileSync(join(home, name), text);
  useCodexHome(home);
  return home;
}

/** A config file whose root key sets `value`, ahead of a table. */
export const effort = (value: string) => `model_reasoning_effort = "${value}"\n\n[hooks]\n`;
