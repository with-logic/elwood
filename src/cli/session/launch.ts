/**
 * Adapter launch mapping for the headless CLI session facade.
 * Implements PRD §12A.2/§12A.5 and C-CLI-05/C-CLI-06/C-CLI-08/C-CLI-15/C-API-61.
 */

import { claudeModelSelector } from "../../claude/models/selector.ts";
import { startClaudeWithId } from "../../claude/session/index.ts";
import type { ClaudeSessionApi } from "../../claude/session/interface.ts";
import { resumeClaude } from "../../claude/session/resume.ts";
import { codexModelOverride } from "../../codex/command.ts";
import { startCodexWithId } from "../../codex/session/index.ts";
import { resumeCodex } from "../../codex/session/resume.ts";
import type { CodexSessionApi } from "../../codex/session/types.ts";
import type { ElwoodAgentSession } from "../../core/agent-session.ts";
import {
  assertLaunchDirectoryUnchanged,
  type CheckedLaunchDirectory,
  checkLaunchDirectory,
  recheckLaunchDirectoryOnFailure,
} from "../../runtime/session/launch-directory.ts";
import { ensurePrivateStateRoot } from "../../state/private-session.ts";
import { optional } from "../request/values.ts";
import type { EffectiveRunRequest } from "../types.ts";

export type CliLaunchDependencies = {
  readonly prepareStateRoot: typeof ensurePrivateStateRoot;
  readonly startClaude: (
    options: Parameters<typeof startClaudeWithId>[0],
    id: string,
    directory?: CheckedLaunchDirectory,
  ) => Promise<ClaudeSessionApi>;
  readonly resumeClaude: typeof resumeClaude;
  readonly startCodex: (
    options: Parameters<typeof startCodexWithId>[0],
    id: string,
    directory?: CheckedLaunchDirectory,
  ) => Promise<CodexSessionApi>;
  readonly resumeCodex: typeof resumeCodex;
};

export const defaultCliLaunchDependencies: CliLaunchDependencies = {
  prepareStateRoot: ensurePrivateStateRoot,
  startClaude: startClaudeWithId,
  resumeClaude,
  startCodex: startCodexWithId,
  resumeCodex,
};

/** Build exactly one adapter path; resumes never fall back to a new session. */
export function createCliLaunch(
  request: EffectiveRunRequest,
  id: string,
  dependencies: CliLaunchDependencies,
): () => Promise<ElwoodAgentSession> {
  if (request.agent === "claude") return claudeLaunch(request, id, dependencies);
  return codexLaunch(request, id, dependencies);
}

function claudeLaunch(
  request: EffectiveRunRequest & { readonly agent: "claude" },
  id: string,
  dependencies: CliLaunchDependencies,
): () => Promise<ClaudeSessionApi> {
  const common = {
    cwd: request.cwd,
    stateDir: request.stateDir,
    // `--trust` is the caller's choice, so it also approves a prompt that discloses the folder's
    // hooks (§12A.2). `startClaudeWithId`'s probe policy would leave that prompt unanswered.
    autotrust: request.trust,
    permissionMode: request.permissionMode ?? "dontAsk",
    ...optional(request.initialSize, "initialSize"),
    ...optional(request.reasoningEffort, "reasoningEffort"),
  };
  if (request.resume !== undefined) {
    const model = request.model;
    return () =>
      dependencies.resumeClaude({
        ...common,
        elwoodSessionId: id,
        // Preserve the recognized display labels accepted by the former picker path.
        ...(model === undefined ? {} : { model: claudeModelSelector(model) ?? model }),
      });
  }
  return async () => {
    const directory = await prepareStateRoot(request, dependencies);
    return await dependencies.startClaude(
      { ...common, ...(request.model === undefined ? {} : { model: request.model }) },
      id,
      directory,
    );
  };
}

function codexLaunch(
  request: EffectiveRunRequest & { readonly agent: "codex" },
  id: string,
  dependencies: CliLaunchDependencies,
): () => Promise<CodexSessionApi> {
  const common = {
    cwd: request.cwd,
    stateDir: request.stateDir,
    autotrust: request.trust,
    sandbox: request.sandbox ?? "workspace-write",
    approvalPolicy: request.approvalPolicy ?? "never",
    ...optional(request.initialSize, "initialSize"),
    ...optional(request.reasoningEffort, "reasoningEffort"),
  };
  if (request.resume !== undefined)
    return () =>
      dependencies.resumeCodex({
        ...common,
        elwoodSessionId: id,
        ...(request.model === undefined
          ? {}
          : { configOverrides: [codexModelOverride(request.model)] }),
      });
  return async () => {
    const directory = await prepareStateRoot(request, dependencies);
    return await dependencies.startCodex(
      { ...common, ...(request.model === undefined ? {} : { model: request.model }) },
      id,
      directory,
    );
  };
}

/**
 * Prepares a new session's state root, which is made only while its workspace exists. A
 * workspace removed since it was validated fails the launch as the adapter's start failure
 * (C-API-61), not as a state error.
 */
async function prepareStateRoot(
  request: EffectiveRunRequest,
  dependencies: CliLaunchDependencies,
): Promise<CheckedLaunchDirectory> {
  const directory = await checkLaunchDirectory(request.agent, request.cwd);
  await recheckLaunchDirectoryOnFailure(directory, async () =>
    dependencies.prepareStateRoot(request.stateDir, request.cwd, undefined, () =>
      assertLaunchDirectoryUnchanged(directory),
    ),
  );
  return directory;
}
