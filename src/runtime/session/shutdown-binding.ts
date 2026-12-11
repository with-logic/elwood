/** Binds one session's lifecycle callbacks to coordinated shutdown (PRD §9.1, §9.4). */

import type { ElwoodSessionStatus, ElwoodWarningEvent } from "../../core/types.ts";
import type { PtyProcess } from "../../pty/types.ts";
import type { SessionRuntime } from "../../state/runtime-paths.ts";
import { removeSessionFiles } from "../../state/store.ts";
import { ShutdownCoordinator } from "../shutdown/coordinator.ts";
import { terminatePty } from "../shutdown/terminate.ts";
import type { SessionStartupCleanup } from "../startup/cleanup.ts";
import type { SessionStatusEngine, StatusEvidenceKind } from "../status-evidence.ts";
import type { SessionLoops } from "./loops.ts";
import type { SessionReapPolicy } from "./reap.ts";
import { managedShutdown, type ShutdownEvidence } from "./shutdown.ts";

type ShutdownBindingInput = {
  readonly pty: PtyProcess;
  readonly stateDir: string;
  readonly runtime: SessionRuntime;
  readonly reapPolicy: SessionReapPolicy;
  readonly loops: SessionLoops;
  readonly elwoodSessionId: () => string;
  readonly status: () => ElwoodSessionStatus;
  readonly cleanupRuntime: () => Promise<void>;
  readonly submitEvidence: (kind: StatusEvidenceKind) => void;
};

export class SessionShutdownBinding {
  private readonly input: ShutdownBindingInput;
  private pending: ShutdownEvidence | undefined;
  private readonly prepareClear: () => void;
  private readonly managed: ReturnType<typeof managedShutdown>;
  private exitFinalization: Promise<void> | undefined;
  private readonly waitingShutdowns = new Map<() => Promise<void>, Promise<void>>();
  private resolveExitFinalization: (() => void) | undefined;

  constructor(input: ShutdownBindingInput) {
    this.input = input;
    this.prepareClear = () => input.loops.prepareClear();
    this.managed = managedShutdown(new ShutdownCoordinator(), () => ({
      pty: input.pty,
      removeFiles: async () => {
        await input.runtime.stateOwnership.waitForCleanup();
        // Check after every awaited cleanup, directly around the synchronous removals.
        if (!input.runtime.stateOwnership.current()) return;
        removeSessionFiles({
          stateDir: input.stateDir,
          elwoodSessionId: input.elwoodSessionId(),
          socketHome: input.runtime.socketHome,
        });
        input.runtime.stateOwnership.release();
      },
      reapPolicy: input.reapPolicy,
      status: input.status,
      claimShutdown: (evidence) => {
        this.pending ??= evidence;
      },
      pauseLoops: () => input.loops.pause(),
      clearOrPauseLoops: async (reason) => {
        input.loops.pause();
        await input.runtime.stateOwnership.waitForCleanup();
        if (input.runtime.stateOwnership.current()) input.loops.clear(reason);
      },
      cleanupRuntime: async () => {
        await input.cleanupRuntime();
        // A signal may have opened the barrier after this shutdown call began.
        await this.exitFinalization;
      },
      submitEvidence: input.submitEvidence,
    }));
  }

  stop(): Promise<void> {
    return this.afterExitFinalization(this.managed.stop);
  }

  kill(): Promise<void> {
    this.prepareClear();
    return this.afterExitFinalization(this.managed.kill);
  }

  teardown(): Promise<void> {
    this.prepareClear();
    return this.afterExitFinalization(this.managed.teardown);
  }

  /** Open the finalization barrier; shutdown methods wait on it before signaling or cleanup. */
  beginExitFinalization(): void {
    this.exitFinalization = new Promise((resolve) => {
      this.resolveExitFinalization = resolve;
    });
  }

  /** Release from submitExit finally, even when terminal-status delivery throws. */
  completeExitFinalization(): void {
    this.resolveExitFinalization?.();
  }

  private afterExitFinalization(work: () => Promise<void>): Promise<void> {
    if (!this.exitFinalization) return work();
    const waiting = this.waitingShutdowns.get(work);
    if (waiting) return waiting;
    // At most one continuation per verb; distinct verbs retain coordinator escalation.
    const pending = this.exitFinalization
      .then(work)
      .finally(() => this.waitingShutdowns.delete(work));
    this.waitingShutdowns.set(work, pending);
    return pending;
  }

  /**
   * The session's share of a failed startup's cleanup (PRD §9.1, C-LIFE-10). `before`
   * closes the session and pauses its loops. `pty.terminate` ends the PTY with the
   * session's own one-shot reaper, the one its exit path reaps with, so the group is
   * reaped once. Once the session has seen the PTY exit, the leader's pid may be reused,
   * so the PTY is never signaled again: only that shared reaper runs, which does nothing
   * if the exit's reap succeeded and retries it if it failed.
   */
  startupCleanupResources(
    closeSession: () => void,
    cancelReadiness: () => void,
  ): SessionStartupCleanup {
    const { pty, reapPolicy, loops } = this.input;
    return {
      before: () => {
        closeSession();
        cancelReadiness();
        loops.pause();
      },
      pty: {
        pid: pty.pid,
        terminate: async (timeouts) => {
          if (this.exitFinalization === undefined) {
            await terminatePty(pty, "SIGTERM", reapPolicy.reaper, timeouts);
          } else {
            reapPolicy.reaper.reap();
          }
        },
      },
    };
  }

  finalizeExit(engine: SessionStatusEngine, warn: (warning: ElwoodWarningEvent) => void) {
    const evidence = this.exitEvidence();
    try {
      return engine.submit(evidence);
    } finally {
      this.completeExitFinalization();
      const warning =
        evidence === "terminal_exited" ? this.input.reapPolicy.bestEffort() : undefined;
      if (warning) warn(warning);
    }
  }

  exitEvidence(): ShutdownEvidence | "terminal_exited" {
    return this.pending ?? "terminal_exited";
  }
}
