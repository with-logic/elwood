/** POSIX shell argument quoting, login tuple and clean-shell exec shared below runtime/PTY (PRD §4.2). */
/** Quote one POSIX shell argument, escaping any embedded single quotes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
export type LoginShellArgs = readonly ["-l", "-i", "-c", string];

/**
 * The login shell's last step: replace itself with a privileged `/bin/sh` that runs `script`,
 * its `$0` `name`, with the words that follow as `"$@"`. The step runs the shell's own `exec`,
 * never a startup file's function of that name (zsh's `command` finds only external commands,
 * so zsh takes `builtin`), and the privileged `sh` reads no startup file and imports no
 * function from the environment, so nothing of the user's runs in it (C-PERF-05, C-PTY-10).
 */
export function cleanShellExec(script: string, name: string): string {
  return `elwood_exec=command; [ -z "\${ZSH_VERSION-}" ] || elwood_exec=builtin; "$elwood_exec" exec /bin/sh -p -c ${shellQuote(script)} ${name}`;
}
