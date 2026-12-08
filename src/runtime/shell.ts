/**
 * User shell helpers shared by preflight and PTY launch.
 * Implements PRD §4.2 with the session's launch handoff (C-PTY-10), the probe start line of §9.2 (C-PTY-08, C-PERF-05), and the e2e
 * home guard of §12 (C-E2E-24).
 */

import { userInfo } from "node:os";
import type { LoginShellArgs } from "../core/shell.ts";
import type { LaunchHandoff } from "../pty/launch-handoff.ts";
import {
  guardedVariables,
  type HomeVariable,
  homeGuardExitCode,
  homeGuardHomesKey,
  homeGuardStopMarker,
  privateHomes,
} from "./home-guard/index.ts";
import { commandLookupScript } from "./probe/lookup.ts";
import {
  probeControlClose,
  probeControlFd,
  probeExec,
  probeNotFoundHandlerReset,
  probeStartScript,
} from "./probe/start.ts";
import { shellQuote } from "./shell-quote.ts";

export function userShell(): string {
  return userInfo().shell || "/bin/zsh";
}

/** The login shell's arguments; the script to run is always the fourth. */
export type { LoginShellArgs } from "../core/shell.ts";
export { shellQuote };

/** The interactive login shell's arguments for `script`, shared by the PTY and the probes. */
function loginShellArgs(script: string): LoginShellArgs {
  return ["-l", "-i", "-c", script];
}

/**
 * Interactive login shell for the agent PTY — matches Terminal.app (§4.2). After the startup
 * files and the guards, a session's launch marks its handoff to `command` on its terminal
 * (C-PTY-10); a launch with no `handoff` never takes the backstop's release.
 */
export function loginShellCommand(command: string, handoff?: LaunchHandoff): LoginShellArgs {
  return loginShellArgs(`${homeGuardScript("session")}${handoff?.script ?? ""}${command}`);
}

/**
 * Interactive login shell for the non-PTY probes (`--version`, `update`, `--help`).
 * The same shell and flags as `loginShellCommand` (C-PTY-08): the probes and the agent
 * PTY must resolve the same CLI installation, so a probe loads the same user PATH the
 * PTY launch does. Before the command run, in order: the start line, written on the
 * runner's private control descriptor or, from a shell that closed it, on stdout, so the
 * probe runner can bound the user's profile and the CLI separately; in the e2e suite, the
 * home guard; and the removal of the user's not-found handlers, so a missing CLI reads as
 * missing (C-PERF-05). The command's bound starts at the start line, so it covers what runs
 * between the line and the CLI too: a few builtins.
 */
export function probeShellCommand(command: string, lookupCommand?: string): LoginShellArgs {
  return loginShellArgs(`${probePreamble(lookupCommand)}${probeExec(command)}`);
}

/** Status-only lookups discard command output and every profile’s original streams. */
export function probeShellStatus(command: string): LoginShellArgs {
  return loginShellArgs(`${probePreamble()}${command} >/dev/null 2>&1`);
}

/** One production preamble for output-capturing and status-only probes. */
function probePreamble(lookupCommand?: string): string {
  const lookup = lookupCommand === undefined ? "" : commandLookupScript(lookupCommand);
  return `${probeStartScript}${homeGuardScript("probe")}${probeNotFoundHandlerReset}${lookup}${probeControlClose}`;
}

/**
 * Why the guard stops a launch: the list cannot be read, or a guarded variable is no longer an
 * exported, resolvable registered home (replaced, unset, unexported, or unresolvable).
 */
type Refusal =
  | { readonly kind: "unreadable_list" }
  | { readonly kind: "invalid_home"; readonly variable: HomeVariable };

function refusalReason(refusal: Refusal): string {
  switch (refusal.kind) {
    case "unreadable_list":
      return `${homeGuardHomesKey} is not a JSON array of absolute paths`;
    case "invalid_home":
      return `the login shell left ${refusal.variable} unexported or not one of the suite's private homes`;
  }
}

/** The launch a guard script stops: a session, in its PTY, or a probe, which has no terminal. */
type GuardedLaunch = "session" | "probe";

/**
 * Shell code that writes the stop marker with why the guard stopped the launch, and exits
 * `homeGuardExitCode`. Not on stderr, nor first on stdout, which a startup file can redirect. A
 * session's shell writes to its terminal, `/dev/tty`, which its PTY captures however the
 * startup files redirected stdin, stdout, or stderr. A probe runs in a session of its own, with
 * no terminal (`runProbe`), so it writes on the runner's control descriptor, where its start
 * line went. Either falls back to stdout only if it cannot write there: a probe shell that
 * closed the descriptor wrote its start line on stdout too.
 */
function refuse(refusal: Refusal, launch: GuardedLaunch): string {
  const line = shellQuote(`${homeGuardStopMarker}: ${refusalReason(refusal)}`);
  const write = `printf '%s\\n' ${line}`;
  const channel = launch === "session" ? "/dev/tty" : `&${probeControlFd}`;
  return `{ { ${write} >${channel}; } 2>/dev/null || ${write}; exit ${homeGuardExitCode}; }; `;
}

// The real path of `$elwood_home`, resolved as the CLI will, against the shell's cwd. `builtin`
// skips a user's `cd` function or alias, an empty `CDPATH` keeps a relative name relative,
// zsh's `-q` skips `chpwd` hooks, and only `pwd` may print: a zsh `cd` can print the
// directory it changed to.
const realHome =
  `elwood_home=$(CDPATH=; if [ -n "\${ZSH_VERSION-}" ]; then builtin cd -q -P -- "$elwood_home"; ` +
  'else builtin cd -P -- "$elwood_home"; fi >/dev/null 2>&1 && builtin pwd -P)';

/**
 * The e2e suite's CLI home guard (PRD §12, C-E2E-24). The suite points `CLAUDE_CONFIG_DIR`
 * and `CODEX_HOME`, plus `CLAUDE_CODE_TMPDIR`, at private roots listed in
 * `ELWOOD_E2E_PRIVATE_HOMES`, but
 * each CLI starts through the user's login shell, whose startup files run after Elwood hands
 * over its environment and could replace, unset, or unexport them. Each variable that
 * Elwood's own environment sets to a listed home is guarded: the login shell, after its
 * startup files, exits `homeGuardExitCode` before the agent or probe command unless the
 * variable is still exported and its real path is a listed home. A list that cannot be read
 * stops every launch. With no list, as outside the suite, the script is empty. `launch` picks
 * where the guard reports a stop (`refuse`).
 */
export function homeGuardScript(launch: GuardedLaunch): string {
  const raw = process.env[homeGuardHomesKey] ?? "";
  if (raw === "") return "";
  const homes = privateHomes(raw);
  if (homes === undefined) return refuse({ kind: "unreadable_list" }, launch);
  const listed = homes.map(shellQuote).join("|");
  return guardedVariables(homes)
    .map(
      // `printenv` sees only what the shell exports, which is what the CLI inherits.
      (name) =>
        `elwood_home=$(command printenv ${name}) && ${realHome} && ` +
        `case "$elwood_home" in ${listed}) true;; *) false;; esac || ` +
        refuse({ kind: "invalid_home", variable: name }, launch),
    )
    .join("");
}
