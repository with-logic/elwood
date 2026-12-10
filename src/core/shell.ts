/** POSIX shell argument quoting, login tuple and clean-shell exec shared below runtime/PTY (PRD §4.2). */
/** Quote one POSIX shell argument, escaping any embedded single quotes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
export type LoginShellArgs = readonly ["-l", "-i", "-c", string];

/** The `$0` of each clean shell Elwood runs: a session's launch and a probe's command. */
export type CleanShellName = "elwood-launch" | "elwood-probe-exec";

/**
 * Shell source for a `/usr/bin/sed` filter, never one the startup files' `PATH` finds, that
 * prints each declared name.
 */
const declaredNamesFilter = (namePattern: string) =>
  String.raw`/usr/bin/sed -n -e 's/^export \(${namePattern}\)=.*/\1/p' -e 's/^declare -x \(${namePattern}\)=.*/\1/p' 2>/dev/null`;

/**
 * Shell source for a command substitution that lists the name of each exported variable
 * `namePattern`, a `sed`
 * basic regular expression, matches whole: `export -p` (`export NAME=…`, or bash's `declare -x
 * NAME=…`) through `/usr/bin/sed`. A shell's caller must skip a listed word that is not a set
 * variable's name, such as a startup file's trap printing into the substitution, or a line of
 * an exported value that `export -p` prints as it is. A system without `/usr/bin/sed` lists
 * none.
 */
export function exportedNamesSubstitution(namePattern: string): string {
  return `$(export -p 2>/dev/null | ${declaredNamesFilter(namePattern)})`;
}

/**
 * Shell source for the same list, from `export -p` output the shell saved in `variable`, as a
 * command substitution whose status is `sed`'s, so a caller can tell a list `sed` cut short.
 */
export function declaredNamesInSubstitution(variable: string, namePattern: string): string {
  return `$(printf '%s\\n' "$${variable}" | ${declaredNamesFilter(namePattern)})`;
}

// macOS strips every `DYLD_*` variable from a protected binary such as `/bin/sh` when it
// starts, so the login shell passes each one it exports to the clean shell as an argument,
// `NAME=value`, between two `elwood-dyld-end` words, and the clean shell exports it back for
// the command (PRD §4.2). No variable carries them, so none the caller set is touched. A word
// that is not a set `DYLD_` name is skipped. A system without `/usr/bin/sed` forwards nothing,
// and none whose `/bin/sh` strips `DYLD_*` lacks it.
const dyldEnd = "elwood-dyld-end";
const forwardDyld = String.raw`set -- ${exportedNamesSubstitution("DYLD_[A-Za-z0-9_]*")} ${dyldEnd}; while [ "$1" != ${dyldEnd} ]; do case $1 in DYLD_*[!A-Za-z0-9_]*) ;; DYLD_?*) if eval "[ \"\${$1+set}\" = set ]"; then eval "set -- \"\$@\" \"\$1=\${$1}\""; fi ;; esac; shift; done; `;
const restoreDyld = `shift; while [ "$1" != ${dyldEnd} ]; do export "$1"; shift; done; shift; `;

/**
 * The login shell's last step: replace itself with a privileged `/bin/sh` that runs `script`,
 * its `$0` `name`, with the words that follow as `"$@"`. The step runs the shell's own `exec`,
 * never a startup file's function of that name (zsh's `command` finds only external commands,
 * so zsh takes `builtin`), and the privileged `sh` reads no startup file and imports no
 * function from the environment, so nothing of the user's runs in it (C-PERF-05, C-PTY-10).
 * The `DYLD_*` variables the login shell exports reach `script` as they would any command.
 */
export function cleanShellExec(script: string, name: CleanShellName): string {
  return `${forwardDyld}elwood_exec=command; [ -z "\${ZSH_VERSION-}" ] || elwood_exec=builtin; "$elwood_exec" exec /bin/sh -p -c ${shellQuote(`${restoreDyld}${script}`)} ${name} "$@" ${dyldEnd}`;
}
