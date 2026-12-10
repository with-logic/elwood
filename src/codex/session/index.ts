/** CodexSessionApi entry points: preflight, record creation, and socket-home-guarded start. Implements PRD §5.5, §5.6, §5.7, §7A, §8, §9. */

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { checkedInputBytes } from "../../core/control-queue/budget.ts";
import { applyCodexHighTrust } from "../../core/high-trust.ts";
import { queuePersonaMessage } from "../../core/persona.ts";
import { codexReasoningEfforts, validateReasoningEffort } from "../../core/reasoning-effort.ts";
import { validateSpeed } from "../../core/speed/validate.ts";
import { preflightEvents } from "../../core/warnings/version.ts";
import { snapshotEnvironment } from "../../runtime/environment.ts";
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
import { codexLaunchPosture, withCodexLaunch } from "../../state/launch-posture.ts";
import { sessionRuntime } from "../../state/runtime-paths.ts";
import { releaseLaunchSocket } from "../../state/socket-home.ts";
import { withLaunchOwnership } from "../../state/startup-ownership.ts";
import { createSessionRecord, defaultStateDir, type SessionRecord } from "../../state/store.ts";
import { validateConfigOverrides } from "../config/overrides.ts";
import * as preflight from "../preflight.ts";
import { type CodexLaunchOptions, codexHomeReportPath, explainCodexStartFailure } from "../pty.ts";
import { buildCodexSession } from "./build.ts";
import type { CodexSessionApi, StartCodexOptions } from "./types.ts";

export {
  resetCodexSessionSeamsForTests,
  setCodexHookBridgeFactoryForTests,
} from "./bridge.ts";

/**
 * @deprecated Prefer the `CodexSession` class (`new CodexSession(options)`), which starts
 * lazily and exposes both `send`/`stream` and this full control surface. `startCodex`
 * remains the low-level eager factory and is used internally; it will be removed once the
 * sole consumer migrates.
 */
export function startCodex(rawOptions: StartCodexOptions): Promise<CodexSessionApi> {
  return startCodexWithId(rawOptions, randomUUID());
}

/** Internal deterministic-identity start used by owners that must clean failed launch state. */
export async function startCodexWithId(
  rawOptions: StartCodexOptions,
  elwoodSessionId: string,
  checkedDirectory?: CheckedLaunchDirectory,
): Promise<CodexSessionApi> {
  // Resolve BOTH cwd and stateDir to ABSOLUTE before the preflight `await`: a relative
  // path resolved after the await could point elsewhere if the caller's (or preflight's)
  // process.cwd() changed during it, splitting where state is written from where the CLI
  // launches (§8.1, §8.2). Thread the resolved cwd everywhere so the record, launch, and
  // PTY spawn all agree. `highTrust` expands to its concrete posture (or rejects a
  // conflicting explicit one) HERE, before preflight, so the persisted record and the
  // launch command both carry the expanded posture (C-API-54).
  const options = applyCodexHighTrust(
    snapshotEnvironment({
      ...rawOptions,
      cwd: resolveLaunchDirectory("codex", rawOptions.cwd),
    }),
  );
  checkedInputBytes(options.persona ?? "");
  validateConfigOverrides(options.configOverrides);
  const stateDirPath = resolve(options.stateDir ?? defaultStateDir(options.cwd));
  // Before the default state path, which is under `cwd`, is inspected: a bad `cwd` is the error.
  const { directory, assertCwdUnchanged } = await prepareLaunchDirectory(
    "codex",
    options.cwd,
    checkedDirectory,
  );
  assertCwdUnchanged();
  validateSpeed("codex", options.serviceTier);
  validateReadinessBackstop(options.readinessBackstopMs, "codex_invalid_readiness_backstop");
  const stateDir = canonicalStatePath(stateDirPath);
  const { warnings, supportsFileProfiles } = await recheckLaunchDirectoryOnFailure(directory, () =>
    preflight.preflightCodexLaunch({
      strictVersionCheck: options.strictVersionCheck ?? false,
      autoupdate: options.autoupdate ?? false,
      directory: { ...directory, env: options.env },
    }),
  );
  const session = await recheckLaunchDirectoryOnFailure(directory, () => {
    prepareLaunchState("codex", stateDir, {
      cwd: options.cwd,
      assertCwdUnchanged,
      isImplicitDefaultStateDir: options.stateDir === undefined,
      elwoodSessionId,
    });
    const createdRecord = createSessionRecord({
      cwd: options.cwd,
      id: elwoodSessionId,
      adapter: "codex",
    });
    const record = withCodexLaunch(createdRecord, codexLaunchPosture(options));
    return startCodexFromRecord(
      record,
      stateDir,
      {
        ...options,
        launchDirectory: directory,
        preflightFileProfiles: supportsFileProfiles,
      },
      false,
      warnings,
    );
  });
  return queuePersonaMessage(session, options.persona, session.closing.signal);
}

export function startCodexFromRecord(
  record: SessionRecord,
  stateDir: string,
  options: CodexLaunchOptions,
  resumed: boolean,
  preflightWarnings: readonly preflight.CodexPreflightWarning[],
  ownership?: LaunchReservation,
) {
  // Validate the effort enum before any spawn (C-CODEX-21): both start and resume funnel
  // through here. Codex validates server-side (a bad value fails at the first turn), so
  // this turns a deferred provider error into a fast, clear start-time rejection.
  validateSpeed("codex", options.serviceTier);
  validateReasoningEffort(
    options.reasoningEffort,
    codexReasoningEfforts,
    "codex_invalid_reasoning_effort",
  );
  // `sessionRuntime` ensures the session's STABLE out-of-tree home and reserves a FRESH
  // per-launch socket PATH inside it; the socket is bound later, by `bridge.start()`
  // (after the state/runtime files are written). Wrap the WHOLE build so ANY failure
  // before the session takes ownership releases THIS launch's own socket file, and the
  // shared home only if no concurrent launch's socket is in it (§8.1, §9.1). On success
  // ownership transfers to the returned session; teardown removes the whole home.
  return withLaunchOwnership(
    safeSessionDir(stateDir, record.elwoodSessionId),
    ownership,
    (owner, activate) => {
      const runtime = sessionRuntime(
        {
          stateDir,
          elwoodSessionId: record.elwoodSessionId,
          adapter: "codex",
        },
        owner,
      );
      const report = codexHomeReportPath(runtime);
      return withSocketHomeCleanup(
        () => releaseLaunchSocket(runtime.socketPath),
        () =>
          buildCodexSession({
            record,
            stateDir,
            runtime,
            options,
            resumed,
            preflightWarnings: preflightEvents(record.elwoodSessionId, preflightWarnings),
            activate,
          }).catch((error: unknown) => {
            throw explainCodexStartFailure(error, report);
          }),
      );
    },
  );
}
