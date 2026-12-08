/** Isolate the Codex launch inspected by native response proofs (C-API-48, C-E2E-17). */
import { reportCodexHomeCommand } from "../../../src/codex/config/home.ts";
import { homeGuardScript, shellQuote } from "../../../src/runtime/shell.ts";
import { codexHomeReportPath } from "../../helpers/codex-home.ts";

/** The launch's handoff step (C-PTY-10), whose nonce is its own. */
const handoffStep =
  /^\{ \\command printf '\\033\]7766;elwood-launch;[0-9a-f]{32}\\007' >\/dev\/tty; \} 2>\/dev\/null; /;

/** Accept only the production home guard, handoff and report preamble before Codex's launch. */
export function parseResponseLaunchCommand(command: string | undefined) {
  const reportPath = codexHomeReportPath(command === undefined ? [] : [command]);
  if (reportPath === undefined || command === undefined)
    throw new Error("Unexpected native command");
  const guard = homeGuardScript("session");
  const handoff = command.slice(guard.length).match(handoffStep)?.[0] ?? "";
  const prefix = `${guard}${handoff}${reportCodexHomeCommand(reportPath)}; `;
  const launch = command.slice(prefix.length);
  if (!(command.startsWith(prefix) && launch.startsWith("exec codex ")))
    throw new Error("Unexpected native command");
  return { prefix, launch };
}

/** Preserve the validated preamble and pin the model inside the Codex exec command. */
export function pinResponseLaunchCommand(
  command: string | undefined,
  { resumed, model }: { readonly resumed: boolean; readonly model: string },
): string {
  const { prefix, launch } = parseResponseLaunchCommand(command);
  const modelArgument = `--model ${shellQuote(model)}`;
  const pinned = resumed ? `${launch} ${modelArgument}` : launch;
  if (!pinned.includes(modelArgument)) throw new Error("Missing pinned model");
  return `${prefix}${pinned}`;
}
