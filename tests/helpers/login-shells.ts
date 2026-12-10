/**
 * The login shells the real-shell tests run in (PRD §4.2, §12, C-E2E-24, C-PTY-10): zsh and
 * bash, whichever this machine has, so every suite covers the same shells.
 */

import { existsSync } from "node:fs";

const shells = ["/bin/zsh", "/bin/bash"] as const;
/** A login shell the real-shell tests run. */
export type LoginShell = (typeof shells)[number];

export const loginShells: readonly LoginShell[] = shells.filter((shell) => existsSync(shell));
