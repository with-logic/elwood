/** Resolve the login shell's selected Codex executable before it starts (§4.2). */
import { shellQuote } from "../core/shell.ts";

// Run the fallback with Elwood's Node binary. A user's PATH need only contain Codex.
const resolveWithNode = `${shellQuote(process.execPath)} -e ${shellQuote(
  'process.stdout.write(require("node:fs").realpathSync.native(process.argv[1]))',
)}`;

/** Sets elwood_codex in a clean shell with the PATH supplied by the user's profile. */
export const resolveCodexExecutable =
  "elwood_codex=$(command -v codex) || elwood_codex=codex; " +
  'case "$elwood_codex" in */*) ' +
  'elwood_real=$(if [ -x /usr/bin/realpath ]; then /usr/bin/realpath -- "$elwood_codex"; ' +
  `else NODE_OPTIONS= ${resolveWithNode} -- "$elwood_codex"; fi 2>/dev/null) && elwood_codex=$elwood_real;; esac; `;

/** Preserve the argument vector. Only the executable word needs the resolved path. */
export const canonicalCodexHandoff = `${resolveCodexExecutable}shift; set -- "$elwood_codex" "$@"; `;
