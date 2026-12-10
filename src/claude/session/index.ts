/** ClaudeSessionApi entry points: preflight, record creation, and socket-home-guarded start. Implements PRD §5, §6, §8, §9. */

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { checkedInputBytes } from "../../core/control-queue/budget.ts";
import { applyClaudeHighTrust } from "../../core/high-trust.ts";
import { queuePersonaMessage } from "../../core/persona.ts";
import { claudeReasoningEfforts, validateReasoningEffort } from "../../core/reasoning-effort.ts";
import { validateSpeed } from "../../core/speed/validate.ts";
import type { StartClaudeOptions } from "../../core/types.ts";
import { snapshotEnvironment } from "../../runtime/environment.ts";
import type { ProbeDirectory } from "../../runtime/probe/directory-key.ts";
import { validateReadinessBackstop } from "../../runtime/readiness/backstop-option.ts";
import {
  type CheckedLaunchDirectory,
  prepareLaunchDirectory,
  recheckLaunchDirectoryOnFailure,
  resolveLaunchDirectory,
} from "../../runtime/session/launch-directory.ts";
import { prepareLaunchState } from "../../runtime/session/prepare-state.ts";
import { withSocketHomeCleanup } from "../../runtime/startup/cleanup.ts";
import { canonicalStatePath } from "../../state/canonical-path.ts";
import { safeSessionDir } from "../../state/files.ts";
import type { LaunchReservation } from "../../state/launch-ownership.ts";
import { claudeLaunchPosture, withClaudeLaunch } from "../../state/launch-posture.ts";
import { sessionRuntime } from "../../state/runtime-paths.ts";
import { releaseLaunchSocket } from "../../state/socket-home.ts";
import { withLaunchOwnership } from "../../state/startup-ownership.ts";
import type { SessionRecord } from "../../state/store.ts";
import { createSessionRecord, defaultStateDir } from "../../state/store.ts";
import type { ClaudePreflightWarning } from "../preflight.ts";
import { claudeCanDiscloseHooks, preflightClaudeLaunch } from "../preflight.ts";
import type { ProbeTrustOptions, ProbeTrustRefusal } from "../probe-trust.ts";
import {
  type ClaudeLaunchTrustEvidence,
  captureClaudeStartupTrustEvidence,
} from "../workspace-trust/target.ts";
import { resetClaudeHookBridgeFactoryForTests, setHookBridgeFactoryForTests } from "./bridge.ts";
import { buildClaudeSession } from "./build.ts";
import type { ClaudeSessionApi } from "./interface.ts";
import type { ClaudeLaunchOptions } from "./runtime.ts";

export {
  resetClaudeHookBridgeFactoryForTests as resetClaudeSessionSeamsForTests,
  setHookBridgeFactoryForTests,
};

/**
 * @deprecated Prefer the `ClaudeSession` class (`new ClaudeSession(options)`), which starts
 * lazily and exposes both `send`/`stream` and this full control surface. `startClaude`
 * remains the low-level eager factory and is used internally; it will be removed once the
 * sole consumer migrates.
 */
export function startClaude(rawOptions: StartClaudeOptions): Promise<ClaudeSessionApi> {
  return startClaudeWithId(rawOptions, randomUUID());
}

/**
 * Internal deterministic-identity start used by owners that must clean failed launch state.
 * `onProbeTrustRefused` makes the model probe's workspace trust policy (§5.3), and is called
 * with the reason whenever the policy refuses a prompt.
 */
export async function startClaudeWithId(
  rawOptions: StartClaudeOptions,
  elwoodSessionId: string,
  checkedDirectory?: CheckedLaunchDirectory,
  onProbeTrustRefused?: (reason: ProbeTrustRefusal) => void,
): Promise<ClaudeSessionApi> {
  // Resolve BOTH cwd and stateDir to ABSOLUTE before the preflight `await`: a relative
  // path resolved after the await could point elsewhere if the caller's (or preflight's)
  // process.cwd() changed during it, splitting where state is written from where the CLI
  // launches (§8.1, §8.2). Thread the resolved cwd everywhere so the record, launch, and
  // PTY spawn all agree. `highTrust` expands to its concrete posture (or rejects a
  // conflicting explicit one) HERE, before preflight, so the persisted record and the
  // launch command both carry the expanded posture (C-API-54).
  const options = applyClaudeHighTrust(
    snapshotEnvironment({
      ...rawOptions,
      cwd: resolveLaunchDirectory("claude", rawOptions.cwd),
    }),
  );
  checkedInputBytes(options.persona ?? "");
  const stateDirPath = resolve(options.stateDir ?? defaultStateDir(options.cwd));
  // Before the default state path, which is under `cwd`, is inspected: a bad `cwd` is the error.
  const { directory, assertCwdUnchanged } = await prepareLaunchDirectory(
    "claude",
    options.cwd,
    checkedDirectory,
  );
  assertCwdUnchanged();
  validateSpeed("claude", options.fastMode);
  validateReadinessBackstop(options.readinessBackstopMs, "claude_invalid_readiness_backstop");
  const stateDir = canonicalStatePath(stateDirPath);
  const strict = options.strictVersionCheck ?? false;
  const probeDirectory = { ...directory, env: options.env };
  const warnings = await recheckLaunchDirectoryOnFailure(directory, () =>
    preflightClaudeLaunch({
      strictVersionCheck: strict,
      autoupdate: options.autoupdate ?? false,
      directory: probeDirectory,
    }),
  );
  // After any update the preflight ran, so the policy follows the Claude that will launch.
  const probeTrust =
    onProbeTrustRefused &&
    (await recheckLaunchDirectoryOnFailure(directory, () =>
      probeTrustOptions(probeDirectory, onProbeTrustRefused),
    ));
  const workspaceTrustEvidence = await captureClaudeStartupTrustEvidence(directory);
  const session = await recheckLaunchDirectoryOnFailure(directory, () => {
    prepareLaunchState("claude", stateDir, {
      cwd: options.cwd,
      assertCwdUnchanged,
      isImplicitDefaultStateDir: options.stateDir === undefined,
      elwoodSessionId,
    });
    const createdRecord = createSessionRecord({ cwd: options.cwd, id: elwoodSessionId });
    const record = withClaudeLaunch(createdRecord, claudeLaunchPosture(options));
    return startClaudeFromRecord(
      record,
      stateDir,
      // Set explicitly: an untyped caller's extra option key never reaches this policy.
      { ...options, launchDirectory: directory, probeTrust },
      false,
      { preflightWarnings: warnings, workspaceTrustEvidence },
    );
  });
  return queuePersonaMessage(session, options.persona, session.closing.signal);
}

async function probeTrustOptions(
  directory: ProbeDirectory,
  onRefused: (reason: ProbeTrustRefusal) => void,
): Promise<ProbeTrustOptions> {
  return { canDiscloseHooks: await claudeCanDiscloseHooks(directory), onRefused };
}

export function startClaudeFromRecord(
  record: SessionRecord,
  stateDir: string,
  options: ClaudeLaunchOptions,
  resumed: boolean,
  evidence: {
    readonly preflightWarnings: readonly ClaudePreflightWarning[];
    readonly workspaceTrustEvidence: ClaudeLaunchTrustEvidence | undefined;
  },
  ownership?: LaunchReservation,
) {
  // Validate the effort enum before any spawn (C-CLAUDE-20): both start and resume
  // funnel through here, so a bad value fails fast at the single chokepoint.
  validateSpeed("claude", options.fastMode);
  validateReasoningEffort(
    options.reasoningEffort,
    claudeReasoningEfforts,
    "claude_invalid_reasoning_effort",
  );
  // `sessionRuntime` ensures the session's STABLE out-of-tree home and reserves a FRESH
  // per-launch socket PATH inside it; the socket is bound later, by `bridge.start()`
  // in this same synchronous turn. This keeps a stopping predecessor from deleting an
  // empty home before we bind. Wrap the WHOLE build so ANY failure
  // before the session takes ownership releases THIS launch's own socket file, and the
  // shared home only if no concurrent launch's socket is in it (§8.1, §9.1). On success
  // ownership transfers to the returned session; teardown removes the whole home.
  return withLaunchOwnership(
    safeSessionDir(stateDir, record.elwoodSessionId),
    ownership,
    (owner, activate) => {
      owner.assertCurrent();
      const runtime = sessionRuntime(
        {
          stateDir,
          elwoodSessionId: record.elwoodSessionId,
          adapter: "claude",
        },
        owner,
      );
      return withSocketHomeCleanup(
        () => releaseLaunchSocket(runtime.socketPath),
        () =>
          buildClaudeSession({
            record,
            stateDir,
            runtime,
            options,
            resumed,
            ...evidence,
            activate,
          }),
      );
    },
  );
}
