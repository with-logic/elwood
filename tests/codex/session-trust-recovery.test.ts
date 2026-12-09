/** Codex trust recovery and shutdown integration (C-TRUST-01). */
import { afterEach, vi } from "vitest";

// The driver's own hold-while-blocked loop is covered in its unit suite; this
// captures the guard the session hands it.
let attachGuard: (() => boolean) | undefined;
vi.mock("../../src/codex/images/attach.ts", () => ({
  attachCodexImages: (
    _terminal: unknown,
    _paths: unknown,
    _signal: unknown,
    blocked: () => boolean,
  ) => {
    attachGuard = blocked;
    return Promise.resolve();
  },
}));
const { startCodex } = await import("../../src/index.ts");

import { codexComposer, codexTty } from "../fixtures/trust-composer.ts";
import { trustRecoveryTests } from "../helpers/trust-recovery.ts";
import { becomeReady, installFakes, ptys, resetFakes, tempDir } from "./helpers.ts";
import { legacyTrustFor } from "./launch-trust-frames.ts";

afterEach(() => {
  vi.useRealTimers();
  resetFakes();
});
trustRecoveryTests({
  agent: "codex",
  start: async () => {
    installFakes();
    const cwd = tempDir();
    const session = await startCodex({ cwd, autotrust: true });
    return {
      session,
      pty: ptys.at(-1)!,
      cwd,
      markReady: () => becomeReady(session.elwoodSessionId, cwd),
    };
  },
  native: legacyTrustFor,
  attachGuard: () => attachGuard,
  clear: codexComposer,
  renderClear: codexTty,
});
