/** POSIX shell argument quoting, login tuple and clean-shell exec shared below runtime/PTY (PRD §4.2). */
/** Quote one POSIX shell argument, escaping any embedded single quotes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
export type LoginShellArgs = readonly ["-l", "-i", "-c", string];

/** The `$0` of each clean shell Elwood runs: a session's launch and a probe's command. */
export type CleanShellName = "elwood-launch" | "elwood-probe-exec";

// macOS strips every `DYLD_*` variable from a protected binary such as `/bin/sh` when it
// starts, so the login shell copies each one it exports to `ELWOOD_DYLD_<name>`, which survives,
// and the clean shell exports it back under its own name for the command (PRD §4.2). A word
// that is not a set `DYLD_` name, such as a startup file's trap printing into the substitution,
// is skipped.
const forwardDyld = String.raw`elwood_dyld=; for elwood_name in $(export -p 2>/dev/null | sed -n -e 's/^export \(DYLD_[A-Za-z0-9_]*\)=.*/\1/p' -e 's/^declare -x \(DYLD_[A-Za-z0-9_]*\)=.*/\1/p' 2>/dev/null); do case $elwood_name in DYLD_*[!A-Za-z0-9_]*) ;; DYLD_?*) if eval "[ \"\${$elwood_name+set}\" = set ]"; then eval "export ELWOOD_DYLD_$elwood_name=\"\${$elwood_name}\""; elwood_dyld="$elwood_dyld $elwood_name"; fi ;; esac; done; export ELWOOD_DYLD="$elwood_dyld"; `;
const restoreDyld = String.raw`for elwood_name in $ELWOOD_DYLD; do eval "export $elwood_name=\"\$ELWOOD_DYLD_$elwood_name\"; unset ELWOOD_DYLD_$elwood_name"; done; unset ELWOOD_DYLD elwood_name; `;

/**
 * The login shell's last step: replace itself with a privileged `/bin/sh` that runs `script`,
 * its `$0` `name`, with the words that follow as `"$@"`. The step runs the shell's own `exec`,
 * never a startup file's function of that name (zsh's `command` finds only external commands,
 * so zsh takes `builtin`), and the privileged `sh` reads no startup file and imports no
 * function from the environment, so nothing of the user's runs in it (C-PERF-05, C-PTY-10).
 * The `DYLD_*` variables the login shell exports reach `script` as they would any command.
 */
export function cleanShellExec(script: string, name: CleanShellName): string {
  return `${forwardDyld}elwood_exec=command; [ -z "\${ZSH_VERSION-}" ] || elwood_exec=builtin; "$elwood_exec" exec /bin/sh -p -c ${shellQuote(`${restoreDyld}${script}`)} ${name}`;
}
