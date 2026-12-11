/**
 * Test seams for process, platform, and PTY dependencies.
 * Implements PRD §13 testability without changing public behavior.
 */

import type { DirectoryIdentity } from "../core/directory-identity.ts";
import { resetTrustClearanceSeamForTests } from "../core/trust/clearance-seam.ts";
import { resetNewestVerifiedVersionsForTests } from "../core/warnings/version.ts";
import { nodePtyFactory } from "../pty/node.ts";
import type { PtyFactory } from "../pty/types.ts";
import type { ProbeCleanup } from "./probe/cleanup.ts";
import { resetProbeTimeoutsForTests, runProbe } from "./probe/index.ts";
import { resetConfiguredComposerSeamForTests } from "./readiness/configured-composer-seam.ts";
import { setInputLoopSignalsEnabledForTests } from "./readiness/input-loop-seam.ts";
import { resetSignInScreenSeamForTests } from "./readiness/sign-in-screen-seam.ts";
import { resetBackstopInputSeamForTests } from "./session/backstop-input-seam.ts";

export type CommandResult = {
  /** A private lookup marker and status 127 conclusively identified a missing command. */
  readonly commandLookupFailed?: true;
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: {
    readonly code?: string | undefined;
    readonly syscall?: string | undefined;
    readonly path?: string | undefined;
    readonly message: string;
    readonly origin?: "probe_setup";
    /** Confirmed pre-command refusal or unobserved start, which does not prove no run (§9.2). */
    readonly phase?: "login_shell" | "command_start_unobserved";
    /** The login shell's own status, not a proven command exit status. */
    readonly shellStatus?: number | null;
  } & ProbeCleanup;
};

/** Initial probe cwd and optional original identity, retained across queue/profile boundaries. */
export type CommandOptions = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly signal?: AbortSignal | undefined;
} & (
  | { readonly cwd?: string; readonly directoryIdentity?: undefined }
  | { readonly cwd: string; readonly directoryIdentity: DirectoryIdentity }
);

/**
 * Runs a subprocess and returns its result. Production is async (`spawn`) so a
 * roster of concurrent spawns never serializes on the host event loop; test
 * fakes may stay synchronous — callers always `await` the result.
 */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: CommandOptions,
) => CommandResult | Promise<CommandResult>;

let ptyFactory: PtyFactory | null = null;
let commandRunner: CommandRunner = runProbe;
let platform: string = process.platform;

export function currentPtyFactory(): PtyFactory {
  return ptyFactory ?? nodePtyFactory;
}

export function currentCommandRunner(): CommandRunner {
  return commandRunner;
}

export function currentPlatform(): string {
  return platform;
}

export function setPtyFactoryForTests(factory: PtyFactory): void {
  ptyFactory = factory;
}

export function setCommandRunnerForTests(runner: CommandRunner): void {
  commandRunner = runner;
}

export function setPlatformForTests(value: string): void {
  platform = value;
}

export function resetRuntimeSeamsForTests(): void {
  ptyFactory = null;
  commandRunner = runProbe;
  platform = process.platform;
  resetProbeTimeoutsForTests();
  resetConfiguredComposerSeamForTests();
  setInputLoopSignalsEnabledForTests(true);
  resetSignInScreenSeamForTests();
  resetTrustClearanceSeamForTests();
  resetBackstopInputSeamForTests();
  resetNewestVerifiedVersionsForTests();
}
